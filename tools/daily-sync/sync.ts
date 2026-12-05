import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { homedir } from "node:os";
import { join } from "node:path";
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs";

// Deterministic control plane; no model invocation for /sync or idle polling.
export default function (pi: ExtensionAPI) {
  const root = join(homedir(), "projects/sync-mvp");
  const state = process.env.SYNC_STATE_DIR || join(homedir(), ".local/state/sync-mvp");
  let worker: { agent: string; session: string; pid: number } | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let polling = false;
  let pending: string | undefined;
  let deliveredAt = 0;
  let accountingTask: string | undefined;
  let controllerTimer: ReturnType<typeof setInterval> | undefined;
  async function call(action: string, payload = {}) {
    const r = await pi.exec("python3", [join(root, "core.py"), action, JSON.stringify(payload)], { timeout: 15000, maxBuffer: 128000 });
    if (r.code !== 0 || r.truncated) throw new Error(r.stderr || "Sync response failed/truncated");
    return JSON.parse(r.stdout);
  }
  type InboxItem = { id: string; agent: string; note: string; health: string; kind: string; priority: string | null; text: string };
  // The vault is data; keep terminal control characters out of UI and never turn note text into a command.
  const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
  const project = (id: string) => id.replace(/^client-/, "");
  const skipped = new Set<string>();
  let shown: string | undefined;
  async function openInbox(ctx: ExtensionCommandContext, action = "", feedback = "") {
    if (action === "restart") { skipped.clear(); shown = undefined; }
    if (action === "done" || action === "note" || action === "skip") {
      if (!shown) { ctx.ui.notify("Run /sync to view an item first.", "info"); return; }
      if (action === "skip") skipped.add(shown);
      else {
        await call("review_item", { id: shown, feedback });
        ctx.ui.notify(feedback ? "Review note saved. Item cleared." : "Item cleared from the inbox.", "info");
      }
      shown = undefined;
    }
    const result: { items: InboxItem[]; pending: number; missing_or_empty: number } = await call("inbox");
    const next = result.items.find(i => i.id === shown) || result.items.find(i => !skipped.has(i.id));
    shown = next?.id;
    if (!next) {
      ctx.ui.notify(result.pending ? `${result.pending} still pending. Use /sync restart to revisit the skipped items.` :
        "Sync: no requests for your review in the project notes." +
        (result.missing_or_empty ? ` ${result.missing_or_empty} notes are missing or empty.` : ""), "info");
      return;
    }
    ctx.ui.notify([
      `Sync · ${project(next.agent)} · ${next.priority || next.kind}${next.health === "stale" ? " · worker offline/stale" : ""}`,
      next.text,
      `Source: ${plain(next.note)}`,
      "/sync done · /sync skip · /sync note <text>",
    ].join("\n"), "info");
  }
  const syncCommand = {
    description: "Sync in chat; done, skip, note, restart, status, decisions, dispatch, checkpoint",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      try {
        let result;
        const arg = args.trim();
        if (!arg || ["done", "skip", "restart"].includes(arg)) return await openInbox(ctx, arg);
        if (arg.startsWith("note ")) return await openInbox(ctx, "note", arg.slice(5).trim());
        if (arg === "clear") {
          ctx.ui.setWidget("sync-review", undefined);
          ctx.ui.notify("Sync report hidden. No inbox items changed.", "info");
          return;
        }
        if (arg === "decisions") {
          const { reviews } = await call("decisions");
          ctx.ui.notify(["Sync — recent reviews (local)", ...reviews.slice(0, 5).map((r: any) =>
            `${project(r.agent)} · ${plain(r.item)} — ${plain(r.feedback || "Reviewed")}`),
            ...(reviews.length ? [] : ["No saved reviews yet."]),
          ].join("\n"), "info");
          return;
        }
        if (arg.startsWith("dispatch ")) result = await call("dispatch", JSON.parse(arg.slice(9)));
        else if (arg === "checkpoint") result = await call("checkpoint");
        else if (arg === "status" || arg === "review") result = await call("review");
        else throw new Error('Usage: /sync [done|skip|note <text>|restart|status|clear|decisions|checkpoint|dispatch <JSON>]');
        const lines = result.agents
          ? [`Sync — ${result.host}: ${result.agents.filter((a: any) => a.health === "live").length}/${result.agents.length} workers live`,
             ...result.assignments.slice(0, 6).map((a: any) => `${a.id} → ${a.agent}: ${a.status}${a.result ? "; " + plain(a.result).slice(0, 180) : ""}`),
             "Budget ≤5%: unverified."]
          : [JSON.stringify(result)];
        ctx.ui.notify(lines.join("\n"), "info");
      } catch (e) { ctx.ui.notify(String(e), "error"); throw e; }
    },
  };
  pi.registerCommand("sync", syncCommand);
  pi.registerCommand("daily-sync", syncCommand);
  pi.registerCommand("sync-worker", {
    description: "Opt this Pi session into Sync: <agent-id> [vault-note.md] (defaults to a project status note)",
    handler: async (args, ctx) => {
      if (ctx.cwd === root) throw new Error("The Sync controller cannot enroll as a worker");
      const [agent, note, ...extra] = args.trim().split(/\s+/);
      if (!agent || extra.length) throw new Error("Usage: /sync-worker <agent-id> [vault-relative-note.md]");
      if (worker && worker.agent !== agent) throw new Error("Session already enrolled; restart before changing identity");
      worker = { agent, session: ctx.sessionManager.getSessionId(), pid: process.pid };
      try {
        const result = await call("enroll", { ...worker, cwd: ctx.cwd, note });
        pi.appendEntry("sync-worker", { agent, note: result.note });
        pending = result.in_flight?.id;
        accountingTask = pending;
        pi.setActiveTools([...new Set([...pi.getActiveTools(), "sync_report"])]);
        pi.sendMessage({ customType: "sync-rules", content: result.rules, display: true }, { triggerTurn: false });
        if (timer) clearInterval(timer);
        const poll = async () => {
          if (!worker || polling) return;
          polling = true;
          try {
            await call("heartbeat", { ...worker, busy: !ctx.isIdle() || ctx.hasPendingMessages() });
            if (ctx.isIdle() && !ctx.hasPendingMessages() && !pending) {
              const job = await call("claim", worker);
              if (job) {
                pending = job.id;
                accountingTask = job.id;
                deliveredAt = Date.now();
                // Reservation was persisted before enqueue. Never retry ambiguous delivery.
                pi.sendUserMessage(`Sync assignment ${job.id}:\n${job.instruction}\n\n${job.rules}\nProject note: ${job.note}. At completion/blocker use sync_report once; do not send acknowledgment-only messages.`, { deliverAs: "followUp" });
                await call("report", { ...worker, assignment_id: job.id, status: "delivered" });
              }
            }
          } catch (e) { ctx.ui.setStatus("sync", `Sync needs attention: ${String(e).slice(0, 160)}`); }
          finally { polling = false; }
        };
        timer = setInterval(poll, 15000);
        timer.unref();
        ctx.ui.setStatus("sync", `Sync worker: ${agent}`);
        await poll();
      } catch (e) { worker = undefined; throw e; }
    },
  });
  pi.registerTool({
    name: "sync_report", label: "Sync report", defaultActive: false,
    description: "Enrolled workers only: report the current assignment completed, blocked, or failed once. Update project vault notes with progress/next steps/decisions/questions first. Not a delegation tool.",
    parameters: Type.Object({
      assignment_id: Type.String(), status: Type.Union([Type.Literal("completed"), Type.Literal("blocked"), Type.Literal("failed")]),
      result: Type.String({ minLength: 1, maxLength: 2000 }),
    }),
    async execute(_id, params) {
      if (!worker || params.assignment_id !== pending) throw new Error("Not this session's active Sync assignment");
      const result = await call("report", { ...worker, ...params });
      pending = undefined;
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    },
  });
  pi.on("message_end", (event, ctx) => {
    if (!worker || !accountingTask || event.message.role !== "assistant") return;
    // Raw worker run usage, NOT a proven execution-only baseline or communication attribution.
    mkdirSync(state, { recursive: true, mode: 0o700 });
    appendFileSync(join(state, "worker-usage.jsonl"), JSON.stringify({
      timestamp: new Date().toISOString(), day: new Date().toISOString().slice(0, 10),
      agent: worker.agent, task: accountingTask, session: ctx.sessionManager.getSessionId(),
      deliveredAt, classification: "assignment-run-unattributed", usage: event.message.usage,
    }) + "\n", { mode: 0o600 });
  });
  pi.on("session_start", (_event, ctx) => {
    // Set only on the Pi process launched for a new dashboard project, not the tmux session.
    const dashboardProject = process.env.PI_SYNC_PROJECT;
    delete process.env.PI_SYNC_PROJECT;
    if (ctx.cwd === root) {
      pi.setSessionName("Sync");
      mkdirSync(state, { recursive: true, mode: 0o700 });
      const health = () => {
        const tmp = join(state, `controller.${process.pid}.tmp`);
        writeFileSync(tmp, JSON.stringify({ pid: process.pid, session: ctx.sessionManager.getSessionId(), heartbeat: Date.now(), busy: !ctx.isIdle() }), { mode: 0o600 });
        renameSync(tmp, join(state, "controller.json"));
      };
      health();
      controllerTimer = setInterval(health, 15000);
      controllerTimer.unref();
    } else {
      const prior = ctx.sessionManager.getBranch().filter((e: any) => e.type === "custom" && e.customType === "sync-worker").at(-1) as any;
      if (prior?.data?.agent && prior?.data?.note) {
        pi.sendUserMessage(`/sync-worker ${prior.data.agent} ${prior.data.note}`, { expandPromptTemplates: true });
      } else if (dashboardProject && /^client-[A-Za-z0-9_-]{1,80}$/.test(dashboardProject)) {
        pi.sendUserMessage(`/sync-worker ${dashboardProject}`, { expandPromptTemplates: true });
      }
    }
  });
  pi.on("agent_settled", () => { if (!pending) accountingTask = undefined; });
  pi.on("session_shutdown", () => {
    if (timer) clearInterval(timer);
    if (controllerTimer) clearInterval(controllerTimer);
    worker = undefined;
  });
}
