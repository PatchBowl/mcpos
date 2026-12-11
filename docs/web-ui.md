# The web UI

mcpOS has a web UI for everything the CLI does: browse the catalogue, install
servers, set their secrets and settings, test them, keep AI clients in sync,
restore backups, and read logs and health. It is served by the local mcpOS
service and built into the `mcpos` binary, so there is nothing else to install.

## Opening it

```bash
mcpos serve      # in one terminal, if it is not already running
mcpos ui         # opens http://127.0.0.1:7337 in your browser, signed in
```

`mcpos ui --no-open` prints the sign-in link instead of opening a browser.

## Screens

| Screen | What it shows |
|---|---|
| Overview | Every installed server's state (running, stopped, crashed, never run), uptime, last start and crashes, plus every `mcpos doctor` check with its fix. |
| Catalogue | Search and filter by category. Each server shows its pinned source, licence and the secrets it needs. Install writes it into every managed client and shows the diff. |
| Servers | The installed servers and their health. Open one to set its secrets and settings, run the MCP test, read its recent logs, or uninstall it. |
| Clients | Each AI client: whether mcpOS manages it, where its config is, and whether it is in sync. Out-of-sync clients show the diff and a Sync button. You can manage a client at a config path you choose, or stop managing it. The backups list restores any earlier copy, after showing the diff. |
| Logs | The newest log lines across all servers or for one, up to 1,000 per server. |

Secret values go in through a password field and are never shown again: the
UI only ever sees whether a secret is set and when it was saved.

## How sign-in works

The local API needs the token in the data directory (`api-token`), and a web
page cannot read that file. So `mcpos ui`:

1. asks the service, with the token, for a one-time sign-in code;
2. opens `http://127.0.0.1:7337/#code=<code>`. The code is in the URL fragment,
   which browsers never send to the server, so it is not logged anywhere;
3. the page trades the code for the token once (`POST /api/ui/session`),
   removes it from the address bar, and keeps the token in session storage for
   that tab only. It sends the token as a bearer header on every request.

A code works once and expires after two minutes. Closing the tab ends the
sign-in; run `mcpos ui` again to open a new one. A page from any other site
cannot call the API: it has no token, the service only answers requests
addressed to `127.0.0.1` or `localhost` (against DNS rebinding), and the UI
cannot be framed.

Every page is served with a strict Content Security Policy: scripts, styles
and fonts load only from the service itself, and the page talks to nothing
else. The fonts (Bricolage Grotesque and Source Serif 4, both under the SIL
Open Font License) are bundled, so the UI makes no requests to font or
analytics services.

## Building from source

The binary embeds `packages/ui/dist`. To build it yourself:

```bash
bun install
bun run build:ui
bun scripts/build.ts --outfile dist/mcpos
```

Running from source (`bun packages/cli/src/bin.ts serve`), the service serves
`packages/ui/dist` from disk. For UI work, `bun run --filter @mcpos/ui dev`
starts Vite on port 5173 and passes `/api` through to the service on 7337. Run
`mcpos ui --no-open` and open its link with the port changed to 5173.
