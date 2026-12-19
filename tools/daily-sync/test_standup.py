"""Exercise the Pi extension against a loopback fake; never use a real provider."""
import json
import os
from pathlib import Path
import queue
import shutil
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parent


class StandupTest(unittest.TestCase):
    def test_standup_multiple_turns_and_durable_note(self):
        pi = shutil.which('pi') or Path.home() / '.pi/agent/bin/pi'
        if not Path(pi).is_file():
            self.skipTest('Pi not installed')
        requests = []
        results = []

        class FakeProvider(BaseHTTPRequestHandler):
            def do_POST(self):
                req = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                requests.append(req)
                last = req['messages'][-1]
                tools = [t['function']['name'] for t in req.get('tools', [])]
                finish = 'stop'
                delta = {'role': 'assistant', 'content': 'Mock reply'}
                if last['role'] == 'tool':
                    results.append(json.loads(last['content']))
                elif 'sync_item' in tools:
                    text = str(last.get('content', ''))
                    args = ({'action': 'record', 'note': 'Use Monday'} if 'record' in text.lower() else
                            {'action': 'next'} if 'next item' in text.lower() else {'action': 'read'})
                    if 'list voice' in text:
                        args = {'action': 'handoffs'}
                    elif 'voice detail ' in text:
                        key, offset = text.split('voice detail ')[1].split()[:2]
                        args = {'action': 'handoff', 'handoff_id': key, 'offset': int(offset)}
                    finish = 'tool_calls'
                    delta = {'role': 'assistant', 'tool_calls': [{'index': 0, 'id': 'call_' + str(len(requests)),
                              'type': 'function', 'function': {'name': 'sync_item', 'arguments': json.dumps(args)}}]}
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.end_headers()
                for change, reason in [(delta, None), ({}, finish)]:
                    data = {'id': 'standup-test', 'object': 'chat.completion.chunk', 'created': 1, 'model': 'mock',
                            'choices': [{'index': 0, 'delta': change, 'finish_reason': reason}]}
                    self.wfile.write(('data: ' + json.dumps(data) + '\n\n').encode())
                self.wfile.write(b'data: [DONE]\n\n')

            def log_message(self, *_args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), FakeProvider)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        with tempfile.TemporaryDirectory() as d:
            temp = Path(d)
            agent = temp / 'pi'
            agent.mkdir()
            vault = temp / 'vault'
            vault.mkdir()
            (vault / 'inbox').mkdir()
            (vault / 'nodlac_notes').mkdir()
            (vault / 'yerba-magic').mkdir()
            (vault / 'inbox/voice.md').write_text(
                '- 2026-12-17 17:28 ## Daily Sync handoff (ID: YM-20261217-COHORT-PORTFOLIO)\n'
                '[first](../yerba-magic/a.md) [second](../yerba-magic/b.md)\n'
                '- 2026-12-17 17:44 ## Daily Sync design review — DS-20261217-BOUNDARY\n'
                '[security](../nodlac_notes/security.md)\n')
            (vault / 'nodlac_notes/security.md').write_text('security evidence')
            (vault / 'yerba-magic/a.md').write_text('first evidence' + 'a'*10000)
            (vault / 'yerba-magic/b.md').write_text('second evidence')
            (vault / 'sample.md').write_text('## Needs your input\n- [P0] Confirm the date\n- [P1] Pick the next page\n')
            (agent / 'models.json').write_text(json.dumps({'providers': {'mock': {
                'baseUrl': f'http://127.0.0.1:{server.server_port}/v1', 'api': 'openai-completions',
                'apiKey': 'not-a-secret', 'models': [{'id': 'mock'}]}}}))
            env = dict(os.environ, PI_CODING_AGENT_DIR=str(agent), SYNC_ROOT=str(ROOT),
                       SYNC_STATE_DIR=str(temp / 'state'), SYNC_VAULT=str(vault))
            env.pop('PI_SYNC_PROJECT', None)
            def core(action, payload=None):
                args = [shutil.which('python3'), str(ROOT / 'core.py'), action]
                if payload is not None:
                    args.append(json.dumps(payload))
                return json.loads(subprocess.check_output(args, cwd=temp, env=env))
            core('enroll', {'agent': 'client-fixture', 'session': 'fixture', 'pid': os.getpid(),
                            'cwd': d, 'note': 'sample.md'})
            args = [str(pi), '--mode', 'rpc', '--offline', '--no-session', '--no-extensions', '-e', str(ROOT / 'sync.ts'),
                    '--model', 'mock/mock', '--no-mcp', '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-builtin-tools']
            with subprocess.Popen(args, cwd=temp, env=env, text=True, stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
                lines = queue.Queue()
                threading.Thread(target=lambda: [lines.put(json.loads(l)) for l in proc.stdout], daemon=True).start()
                events = []
                def until(pred):
                    while True:
                        event = lines.get(timeout=10)
                        events.append(event)
                        if pred(event):
                            return event
                def prompt(id, message, model=False):
                    proc.stdin.write(json.dumps({'id': id, 'type': 'prompt', 'message': message}) + '\n')
                    proc.stdin.flush()
                    result = until(lambda e: e.get('id') == id)
                    self.assertTrue(result['success'], result)
                    if model:
                        until(lambda e: e['type'] == 'agent_end')
                try:
                    prompt('old', 'OLD_CONTEXT_NOT_FOR_STANDUP', model=True)
                    prompt('start', '/daily-sync', model=True)
                    self.assertTrue(results, (requests, events[-8:]))
                    self.assertEqual(results[-1]['item']['text'], 'Confirm the date')
                    self.assertNotIn('OLD_CONTEXT_NOT_FOR_STANDUP', json.dumps(requests[1]))
                    self.assertEqual([t['function']['name'] for t in requests[1]['tools']], ['sync_item'])
                    if shutil.which('bwrap'):
                        prompt('list', 'list voice', model=True)
                        keys = [r['id'] for r in results[-1]['items']]
                        self.assertEqual(keys, ['DS-20261217-BOUNDARY', 'YM-20261217-COHORT-PORTFOLIO'])
                        for i, key in enumerate(keys):
                            offset, body = 0, ''
                            while offset is not None:
                                prompt(f'detail{i}-{offset}', f'voice detail {key} {offset} please', model=True)
                                body += results[-1]['text']
                                offset = results[-1]['next_offset']
                            self.assertIn('security evidence' if not i else 'first evidence', body)
                            if i:
                                self.assertIn('second evidence', body)
                    prompt('follow', 'Why is the date important?', model=True)
                    self.assertEqual(results[-1]['item']['text'], 'Confirm the date')
                    prompt('save', 'Record this decision: Use Monday', model=True)
                    self.assertTrue(results[-1]['note_saved'])
                    self.assertEqual(core('decisions')['reviews'][0]['feedback'], 'Use Monday')
                    prompt('next', 'Next item, please', model=True)
                    self.assertEqual(results[-1]['item']['text'], 'Pick the next page')
                    prompt('stop', 'end sync')
                    prompt('outside', 'Ordinary prompt again', model=True)
                    self.assertFalse(requests[-1].get('tools'))
                    self.assertFalse(core('review')['assignments'])
                finally:
                    proc.terminate()
                    proc.wait(timeout=8)


if __name__ == '__main__':
    unittest.main()
