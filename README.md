<div align="center">

<img src="site/favicon.svg" width="72" height="72" alt="The mcpOS mark: the Patchbowl stacked bowl wired to a green rail">

# mcpOS

**Every MCP server, set up once.**

Open source, from [Patchbowl](https://patchbowl.dev).

Install an MCP server once and every AI client on your machine gets it,
with your API keys encrypted in one place instead of pasted into config files.

![Release](https://img.shields.io/github/v/release/patchbowl/mcpos)
![License](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)

[Install](docs/install.md) · [Catalogue](catalog/) · [Discussions](https://github.com/PatchBowl/mcpos/discussions) · [Roadmap](#roadmap)

</div>

---

## The problem

You're building with AI. You use Claude Desktop *and* Cursor *and* Cline. Every one of them speaks MCP. Every one of them has its own JSON config file in its own weird location. Every server you install means editing all of them by hand, pasting API keys in plaintext, and praying.

When something breaks, there are no logs. When you upgrade, nothing tells you. When a teammate joins, you send them a Notion doc.

This is the patchbowl. The mess where patches go to die.

## What mcpOS does

mcpOS is one control plane, on your own machine, that owns the truth about *your* MCP servers.

- **Install once, sync everywhere.** Pick a server from the catalogue and mcpOS writes it into every AI client it manages, backing up each config first and leaving your own entries alone.
- **Secrets that aren't plaintext.** API keys are encrypted (AES-256-GCM, key in your OS keychain) and handed to the server when it starts. They are never written into a client config.
- **Health you can see.** Which servers are running, which crashed and why, with every start, exit and stderr line in one place. `mcpos test` checks a server really answers MCP; `mcpos doctor` finds missing runtimes, secrets and configs changed by hand.
- **A catalogue you can check.** Reviewed entries, pinned to a version, added by pull request and validated in CI.
- **Your machine, your rules.** One binary or Docker Compose. No telemetry, no account.

It works with **Claude Desktop, Claude Code, Cursor, Cline, Windsurf, Zed and VS Code**.

## Quickstart

macOS or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/PatchBowl/mcpos/main/scripts/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/PatchBowl/mcpos/main/scripts/install.ps1 | iex
```

Then:

```bash
mcpos serve                  # the local service; keep it running
mcpos ui                     # opens the web UI, signed in
```

Or from the terminal:

```bash
mcpos catalog list
mcpos secrets set github GITHUB_PERSONAL_ACCESS_TOKEN   # prompts, hidden
mcpos install github         # every AI client you use gets it
mcpos test github            # starts it and lists its tools
```

Restart your AI clients and the server is there. Checksums, signatures, Docker
and building from source: [`docs/install.md`](docs/install.md).

## How it works

```
                    ┌──────────────────────────────┐
                    │  mcpOS service (127.0.0.1)   │
                    │  catalogue · vault · health  │
                    └───────▲──────────────┬───────┘
                 secrets,   │              │  writes one entry
                 logs       │              │  per server
                            │              ▼
   ┌────────────────────────┴───┐   ┌──────────────────────────────────┐
   │ mcpos run github           │◀──│ Claude Desktop, Cursor, Cline... │
   │ starts the real server     │   │ "github": {"command": "mcpos",   │
   │ with its keys in its env   │   │   "args": ["run", "github"]}     │
   └────────────────────────────┘   └──────────────────────────────────┘
```

Each client's config gets `mcpos run <server>` instead of the server itself.
When the client starts it, `mcpos run` asks the local service for that server's
secrets, starts the real server with them in its environment and passes stdio
through, reporting every start, exit and stderr line. The client config never
holds a key. The service listens on 127.0.0.1 only and every request carries a
token from your data directory.

mcpOS is the source of truth. Your clients are read replicas.

## What's in the bowl (v0.1)

- [x] A catalogue of 20 reviewed, version-pinned MCP servers ([add one](catalog/README.md))
- [x] Install, uninstall and sync across seven AI clients, with diffs, backups and `mcpos restore`
- [x] Encrypted secrets, kept out of every client config
- [x] Health, logs, `mcpos test` and `mcpos doctor`
- [x] A web UI: `mcpos ui`
- [x] Binaries for macOS, Linux and Windows with signed checksums, a Docker image and Docker Compose

v0.1 is local first: mcpOS runs on the same machine as your AI clients.

## Roadmap

- **v0.2, team mode:** share an mcpOS instance with your team, with roles for secrets
- **v0.3, server audit:** automated security scoring for each catalogue entry
- **v0.4, server builder:** wrap any HTTP API as an MCP server from the UI
- **Later, more patches:** beyond MCP. Prompt packs, agent skills, model configs.

## Self-host on a server

If you run AI clients on a server (Claude Code over SSH, or VS Code Remote with
Cline), mcpOS runs there too. A `$6/mo` droplet is plenty:
[`docs/deploy/digitalocean.md`](docs/deploy/digitalocean.md).

## Why "Patchbowl"?

mcpOS comes from Patchbowl, named for the MCP ecosystem as it is right now: a bowl of half-stuck patches, and we're going to clean it up, one server at a time. The plan is to keep going: every messy corner of AI development gets a patch in the bowl.

## Contributing

Adding a server to the catalogue is one PR with one YAML file: see [`catalog/README.md`](catalog/README.md). Questions and ideas go in [Discussions](https://github.com/PatchBowl/mcpos/discussions).

Full contribution guide: [`CONTRIBUTING.md`](CONTRIBUTING.md). Security reports: [`SECURITY.md`](SECURITY.md).

## Website

`site/` is the landing page served at [mcp.patchbowl.dev](https://mcp.patchbowl.dev). It is plain HTML; deploy it with `npx wrangler deploy` (settings in `wrangler.jsonc`).

## License

[AGPL-3.0](LICENSE): free to self-host forever, share-alike if you fork.
