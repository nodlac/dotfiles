return {
  'christoomey/vim-tmux-navigator',
  cmd = {
    'TmuxNavigateLeft',
    'TmuxNavigateDown',
    'TmuxNavigateUp',
    'TmuxNavigateRight',
    'TmuxNavigatePrevious',
  },
  keys = {
    { '<c-h>', '<cmd><C-U>TmuxNavigateLeft<cr>' },
    { '<c-j>', '<cmd><C-U>TmuxNavigateDown<cr>' },
    { '<c-k>', '<cmd><C-U>TmuxNavigateUp<cr>' },
    { '<c-l>', '<cmd><C-U>TmuxNavigateRight<cr>' },
  },
  -- The plugin wraps at the outermost tmux pane; hand off to the window manager
  -- there instead, matching the C-hjkl binds in tmux.conf. Overriding the
  -- commands (not the keys) covers every mapping that calls them.
  config = function()
    local directions = {
      Left = { key = 'h', edge = 'left', wm = 'left' },
      Down = { key = 'j', edge = 'bottom', wm = 'down' },
      Up = { key = 'k', edge = 'top', wm = 'up' },
      Right = { key = 'l', edge = 'right', wm = 'right' },
    }
    local commands = vim.api.nvim_get_commands {}
    local pane = os.getenv 'TMUX_PANE'
    for name, dir in pairs(directions) do
      local command = 'TmuxNavigate' .. name
      -- The definition calls a script-local function, so s: must be resolved here.
      local navigate = commands[command].definition:gsub('s:', ('<SNR>%d_'):format(commands[command].script_id), 1)
      vim.api.nvim_create_user_command(command, function()
        local at_vim_edge = vim.fn.winnr() == vim.fn.winnr(dir.key)
        local at_tmux_edge = not pane
          or vim.trim(vim.fn.system { 'tmux', 'display-message', '-p', '-t', pane, '#{pane_at_' .. dir.edge .. '}' }) == '1'
        if at_vim_edge and at_tmux_edge then
          local focus = ('aerospace focus %s 2>/dev/null || i3-msg -q focus %s 2>/dev/null'):format(dir.wm, dir.wm)
          vim.fn.jobstart({ 'sh', '-c', focus }, { detach = true })
        else
          vim.cmd(navigate)
        end
      end, {})
    end
  end,
}
