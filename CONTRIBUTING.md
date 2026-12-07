# Contributing to mcpOS

Thanks for being here. mcpOS is small, early, and shaped heavily by the people who show up first, and that includes you.

## The fastest way to help

**Add an MCP server to the catalog.** It's one YAML file, no code, ~10 minutes start to finish. See [`catalog/README.md`](catalog/README.md) for the schema and a walkthrough.

## Other ways to help

- **Try mcpOS and break it.** File an issue with what you tried and what happened.
- **Improve docs.** If something in the README or docs/ tripped you up, a PR fixing it is enormously valuable.
- **Pick up a `good-first-issue`.** We label these weekly. Comment on the issue before you start so we don't double up.
- **Bigger features.** Open an issue first to discuss the approach before writing code. Saves us both time.

## How we work

- **Issues before code.** For anything bigger than a typo fix, open an issue first.
- **PRs stay small.** One thing per PR. Easier to review, faster to merge.
- **Discussions in Discord, decisions in GitHub.** Real-time chat is for thinking out loud; the issue tracker is the record.
- **Be kind.** See [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

## Development setup

mcpOS is TypeScript on [Bun](https://bun.sh). You need Bun (the version is pinned in `package.json` under `packageManager`).

```bash
bun install
bun run lint          # Biome: lint and format check
bun run typecheck     # TypeScript, strict, every package
bun run test          # Vitest
bun run build:ui      # build the web UI
bun run catalog:check       # entries, schema.json and the bundled catalogue
bun run catalog:registries  # every pinned package exists (needs network)
bun run mcpos --help  # run the CLI from source
```

`bun run format` fixes formatting and import order.

The code lives in Bun workspaces under `packages/`:

| Package | What it holds |
|---|---|
| `packages/core` | Paths, store, vault, catalogue loading and client adapters |
| `packages/cli` | The `mcpos` command |
| `packages/ui` | The web UI (React and Vite), served by the local service |
| `packages/catalog-schema` | The catalogue entry schema and the validator CI runs |

Every pull request runs lint, type check, tests and a UI build on macOS, Linux and Windows, plus catalogue validation.

## Licensing

mcpOS is [AGPL-3.0](LICENSE). By contributing, you agree your contributions are licensed under the same terms.

## Questions?

Open a [Discussion](../../discussions) or ping in Discord. We answer within a day.
