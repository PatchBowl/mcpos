# AI clients: install once, sync everywhere

How mcpOS writes servers into the config files of your AI clients, and how it
keeps your own entries safe.

## The short version

```bash
mcpos clients                      # which clients mcpOS found, and whether they are in sync
mcpos install github --dry-run     # show the diff for every client, write nothing
mcpos install github               # add it to every client mcpOS found
mcpos uninstall github             # take it out again
mcpos restore                      # undo the last change, in every client it touched
```

Each client gets the same small entry. It starts the mcpOS launcher, which adds
the server's secrets at run time (see [secrets-and-launcher.md](secrets-and-launcher.md)):

```json
"mcpos-github": { "command": "/usr/local/bin/mcpos", "args": ["run", "github"] }
```

## Supported clients

| Client | Id | Config file | Servers key |
|---|---|---|---|
| Claude Desktop | `claude-desktop` | macOS `~/Library/Application Support/Claude/claude_desktop_config.json`, Windows `%APPDATA%\Claude\claude_desktop_config.json`, Linux `~/.config/Claude/claude_desktop_config.json` | `mcpServers` |
| Claude Code | `claude-code` | `~/.claude.json` (or `$CLAUDE_CONFIG_DIR/.claude.json`); user scope only, project entries are left alone | `mcpServers` |
| Cursor | `cursor` | `~/.cursor/mcp.json` | `mcpServers` |
| Cline | `cline` | the VS Code extension's `globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json`, else the Cline CLI's `~/.cline/data/settings/cline_mcp_settings.json` (`CLINE_MCP_SETTINGS_PATH` and `CLINE_DATA_DIR` are honoured) | `mcpServers` |
| Windsurf | `windsurf` | `~/.config/devin/mcp_config.json` (Windows `%APPDATA%\devin\mcp_config.json`) since Windsurf became Devin Desktop, else the older `~/.codeium/windsurf/mcp_config.json` | `mcpServers` |
| Zed | `zed` | macOS and Linux `~/.config/zed/settings.json`, Windows `%APPDATA%\Zed\settings.json` | `context_servers` |
| VS Code | `vscode` | `~/.copilot/mcp-config.json` (or `$COPILOT_HOME`), which the Copilot agent reads | `mcpServers` |

`XDG_CONFIG_HOME` moves the Linux paths, as it does for the clients. A client
counts as found when its config file or its settings folder exists. When a
client keeps its config somewhere else, point mcpOS at it:

```bash
mcpos clients enable zed --path ~/dotfiles/zed/settings.json
```

`mcpos clients disable <client>` takes mcpOS's entries out of that client and
leaves it alone from then on.

## What mcpOS will and will not touch

- **Only entries whose key starts with `mcpos-`.** Your own servers, and every
  other setting in the file, stay exactly as they are. Before writing, mcpOS
  compares the whole file with mcpOS's entries taken out, before and after; if
  anything else would differ, it refuses.
- **Only the keys it owns inside its entries** (`command`, `args`, and `type` or
  `env` where the client needs them). Fields a client or you add to an mcpOS
  entry, such as Cline's `autoApprove` or VS Code's `tools`, survive a sync.
- **Comments, trailing commas, indentation and line endings are kept.** Zed's
  settings file is JSON with comments; mcpOS edits it in place rather than
  rewriting it.
- **No secrets.** Entries hold the launcher and the server id. If mcpOS runs
  with a data directory or port other than the default, the entry also carries
  `MCPOS_DATA_DIR` or `MCPOS_PORT` so the launcher can find the service.
- **A file it cannot read is left alone.** If a config is not valid JSON, mcpOS
  says which file and which line, writes nothing to it, and carries on with the
  other clients.

## Every write

1. **Plan.** Work out the entries to add, update and remove. Nothing to do
   means no write and no backup.
2. **Show.** `--dry-run` prints a unified diff of each file and stops.
3. **Back up.** The file as it stands is copied into the data directory
   (`backups/<client>/`, owner-only). mcpOS keeps the newest 20 per client.
4. **Write atomically.** The new text goes to a temporary file beside the
   config, which then replaces it in one rename, so a client never reads half a
   file. Permissions are kept, and a config that is a symlink (a dotfiles repo)
   stays a symlink: mcpOS writes through to the file it points at.
5. **Verify.** Read the file back. If it is not what was written, the backup is
   put back.

If the client saves the file between steps 1 and 4, mcpOS notices, plans again
and retries once.

Clients read their config at start, so restart a client (or reload its MCP
servers) after a change.

## Restoring

```bash
mcpos restore --list               # every backup: number, client, time, file
mcpos restore                      # undo the last install, uninstall or sync
mcpos restore cursor               # put back Cursor's file from before its last change
mcpos restore --backup 12          # put back one particular backup
mcpos restore --dry-run            # show the diff first
```

A restore backs up the file as it stands before putting the old one back, so a
restore can itself be undone with `mcpos restore --backup <n>`. If a client had
no config file before mcpOS created one, restoring removes the file.
