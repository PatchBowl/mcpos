# mcpOS: the plan to v0.1 and beyond

Written 2026-12-07. Today the repository holds the README, the contributor files,
the DigitalOcean guide, an empty catalogue (`catalog/_template.yaml` only) and the
landing page at mcp.patchbowl.dev. There is no code yet. This plan turns the
promises on the site and in the README into a build order.

Sizes are engineering weeks for one experienced developer working with AI
assistance. They are for sequencing, not quotes.

## 1. What v0.1 has to deliver

These are already promised in public, so v0.1 is done when each one is true:

1. **Install once, sync everywhere.** Pick a server from the catalogue and mcpOS
   writes it into Claude Desktop, Cursor, Cline, Windsurf and Zed.
2. **Secrets kept encrypted.** API keys are stored encrypted and added at run
   time. They are never written into a client config.
3. **Health you can see.** Which servers are running, which crashed and why, with
   logs in one place.
4. **A catalogue you can check.** Reviewed entries, pinned to a version, added by
   pull request, validated in CI.
5. **Your machine, your rules.** One binary or Docker Compose. No telemetry, no
   account.

## 2. Decisions

Decided:

- **Language: TypeScript** (decided 2026-12-07). Same as `mcp-server-template` and
  the official MCP TypeScript SDK. Runs on Bun; ships as one compiled binary per
  platform (`bun build --compile`) and as a Docker image.
- **Licence: AGPL-3.0**, as published.
- **No telemetry.** Nothing leaves the machine unless the user points it somewhere.

Proposed, to confirm before M0 starts:

- **How secrets stay out of client configs: a launcher shim.** mcpOS writes each
  client entry as `{"command": "mcpos", "args": ["run", "<server-id>"]}`. When the
  client starts the server, `mcpos run` asks the local mcpOS service for that
  server's secrets, starts the real server with them in its environment, and
  pipes stdio through. The client config never holds a key, and every start,
  exit and stderr line is reported back for health and logs. This works with
  every client, including those that only speak stdio.
- **State: one SQLite file** (`bun:sqlite`, Drizzle for the schema) under the
  user's data directory, file mode 600.
- **Encryption: AES-256-GCM** through WebCrypto, one key per install. The key
  lives in the OS keychain on macOS, Windows and desktop Linux, or in
  `MCPOS_MASTER_KEY` on servers and in Docker.
- **Local service:** Hono on `127.0.0.1:7337`, bound to localhost only, with a
  random API token written to the data directory for the CLI and the web UI.
- **Web UI:** React and Vite, bundled into the binary, in the Patchbowl family
  design (paper, ink, green; Bricolage Grotesque and Source Serif 4).
- **Binary and command name: `mcpos`.** Docker image `ghcr.io/patchbowl/mcpos`.
- **Catalogue entry file:** keep `patchbowl.yaml` in server repos (the template
  already ships it) and also accept `mcpos.yaml`; catalogue files in this repo
  stay `catalog/<id>.yaml`.
- **Repository name:** `patchbowl-mcp` can stay, or be renamed `mcpos` (GitHub
  redirects the old URL). Your call; nothing in the build depends on it.

## 3. Milestones to v0.1 (about 9 weeks)

### M0. Foundation (1 week)
- Bun workspaces: `packages/core` (store, vault, catalogue, adapters),
  `packages/cli`, `packages/ui`, `packages/catalog-schema`.
- Biome for lint and format, TypeScript strict, Vitest.
- GitHub Actions on every pull request: type check, lint, tests on macOS, Linux
  and Windows, catalogue validation. Protected `main` with required checks.

### M1. Catalogue (1 week)
- A JSON Schema for catalogue entries (from `catalog/README.md`), with version
  pinning made required (`source.version`) and `secrets` typed.
- A validator in CI that also checks the package exists at that version on npm,
  PyPI or a container registry.
- 20 starter entries, each pinned and reviewed: filesystem, fetch, memory, git,
  GitHub, GitLab, Postgres, SQLite, Slack, Linear, Notion, Sentry, Brave Search,
  Playwright, Google Drive, Cloudflare, Stripe, Supabase, Context7, time.
- The catalogue is bundled into each release and can refresh from this repo.

### M2. Vault and launcher (1.5 weeks)
- Encrypted secret store with set, list (names only), rotate and delete.
- `mcpos run <id>`: fetch secrets, start the pinned server, pipe stdio, report
  lifecycle and stderr. Fails closed with a clear message if mcpOS is not running
  or a required secret is missing.
- Secrets are never logged, never returned by the API in full, never in argv.

### M3. Client adapters (2 weeks)
- One adapter per client, each with read, plan, write, verify and restore:
  Claude Desktop, Cursor, Cline, Windsurf, Zed, plus Claude Code and VS Code
  (both use MCP widely and cost little extra).
- Config paths per OS (macOS, Windows, Linux) found by detection, overridable.
- mcpOS only touches entries it owns (marked by a `mcpos-` key prefix) and
  never edits or removes the user's own entries.
- Every write: backup first, show a diff with `--dry-run`, write atomically,
  re-read to verify. `mcpos restore` puts back the last backup.
- Golden-file tests for every adapter on every OS.

### M4. Health, logs and doctor (1 week)
- Per server: last start, uptime, exit code, crash count, last 1,000 log lines.
- `mcpos test <id>`: start the server, run `initialize` and `tools/list`, report
  the tools found and the time taken.
- `mcpos doctor`: finds missing runtimes (node, uvx, docker), stale configs,
  clients that changed outside mcpOS, and secrets that are missing.

### M5. Web UI (1.5 weeks)
- Screens: catalogue (search, filter by category), installed servers, clients
  (in sync or not, with a sync button and the diff), secrets (names only),
  logs and health.
- Opens at `http://127.0.0.1:7337` from `mcpos ui`.

### M6. Packaging and launch (1 week)
- Release workflow: binaries for macOS (arm64, x64), Linux (x64, arm64) and
  Windows (x64), signed and checksummed, with an SBOM; Docker image; a
  `docker-compose.yml`; a one-line install script.
- README, the DigitalOcean guide and mcp.patchbowl.dev updated to match what
  shipped. The newsletter gets its one launch email.

**v0.1 is local first:** mcpOS and the AI clients run on the same machine.

## 4. After v0.1

| Release | What | Size |
|---|---|---|
| v0.1.1 | **Remote mode.** mcpOS on a droplet or home server. Servers exposed over streamable HTTP with per-client tokens; a paired `mcpos` on the laptop writes the client configs and bridges stdio-only clients. Completes the DigitalOcean guide, including `.do/app.yaml`. | 2 weeks |
| v0.2 | **Team mode.** Accounts, roles, shared servers, secrets scoped per person or per team, audit log of who changed what. | 4 weeks |
| v0.3 | **Server audit.** A security score per catalogue entry: licence, maintenance, permissions asked for, known advisories, network access. Shown in the catalogue and the UI. | 3 weeks |
| v0.4 | **Server builder.** Wrap any OpenAPI or REST API as an MCP server from the UI, generated from `mcp-server-template`. | 4 weeks |
| v1.0 | Prompt packs, agent skills and model configs, managed the same way as servers. | 6 weeks |

## 5. Risks

- **Client config formats change without notice.** Adapters are versioned and
  the golden-file tests run against fixtures captured from each client release;
  `mcpos doctor` warns when a file no longer matches what mcpOS wrote.
- **Running third-party servers is running third-party code.** Pinned versions,
  the audit in v0.3, and a clear warning before installing an unverified entry.
- **Key loss.** If the keychain entry or `MCPOS_MASTER_KEY` is lost, the secrets
  cannot be read. `mcpos secrets export` writes an encrypted backup with a
  passphrase.
