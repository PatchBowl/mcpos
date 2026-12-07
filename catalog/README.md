# The mcpOS Catalog

This directory is the source of truth for every MCP server mcpOS knows about. Each server is one YAML file. Adding a server is one PR.

## Add a server in three steps

1. **Copy the template:**
   ```bash
   cp catalog/_template.yaml catalog/<server-name>.yaml
   ```
2. **Fill in the fields** (see schema below).
3. **Open a PR.** A maintainer will review within ~24 hours.

That's it. No code. No build step. No tests required (we run schema validation in CI).

## Schema

The full schema is [`schema.json`](schema.json) (JSON Schema, generated from
`packages/catalog-schema`). Editors with YAML language support pick it up from
the first line of the template.

```yaml
# catalog/<server-name>.yaml

# Required ---------------------------------------------------------------
id: github                          # unique slug, kebab-case, same as the file name
name: GitHub                        # display name
description: >                      # one or two sentences, plain English
  Read and write GitHub repos, PRs, and issues from your AI client.
category: dev-tools                 # see categories below
source:
  type: npm                         # npm | pypi | docker | github
  package: "@scope/server-name"     # for github sources: repo: "owner/repo"
  version: "1.4.0"                  # exact version or tag; never a range or latest
runtime:
  command: npx                      # the command mcpOS starts
  args: ["-y", "@scope/server-name@1.4.0"]
license: MIT                        # SPDX expression

# Optional but recommended ------------------------------------------------
homepage: https://github.com/owner/repo
maintainer: "@owner"                # GitHub handle of the upstream maintainer
secrets:                            # values mcpOS stores encrypted
  - key: GITHUB_PERSONAL_ACCESS_TOKEN
    description: "PAT with repo scope"
    type: token                     # api-key | token | password | connection-string
                                    # | oauth-client-id | oauth-client-secret | other
    required: true
    docs: https://github.com/settings/personal-access-tokens
settings:                           # non-secret inputs
  - key: ALLOWED_DIRECTORIES
    description: "Directories the server may use"
    type: path-list                 # string | path | path-list | url
    required: true
    default: "..."                  # optional
tags: ["github", "git", "code"]
verified: false                     # true only after security review
```

## Rules the validator checks

CI runs these on every pull request (`bun run catalog:check` and
`bun run catalog:registries` locally):

- **Pinned version.** `source.version` is an exact version or tag, and the
  runtime starts exactly that: `package@version` for npm, `package@version` or
  `package==version` for PyPI, `image:tag` (or `image@sha256:...`) for Docker.
- **The package exists.** The pinned version must be on npm, PyPI, the container
  registry or GitHub (as a tag).
- **Secrets stay out of arguments.** Secrets reach the server only through its
  environment. A `${KEY}` placeholder in `args` must name a setting, never a
  secret.
- **Placeholders are declared.** Every `${KEY}` in `args` is a setting that is
  required or has a default. A `path-list` setting is a whole argument on its
  own and expands to one argument per path.
- **Docker sees its variables.** A Docker runtime passes each secret (and each
  setting not used in `args`) with `"-e", "KEY"`: the name only, never the value.
- **No unknown fields**, so a typo such as `licence:` fails instead of being
  ignored.

After changing any entry, regenerate the catalogue that ships inside mcpOS:

```bash
bun run catalog:bundle
```

CI fails if `packages/core/src/catalog/catalog.json` or `schema.json` is out of
date.

## Server repositories

A server can describe itself in its own repository with `mcpos.yaml` or
`patchbowl.yaml` (the
[mcp-server-template](https://github.com/PatchBowl/mcp-server-template) ships the
latter). The shape is the same, but `source.version` and secret `type` may be
left out there; add them when the entry comes into this catalogue.

## Categories

Pick the one closest. We can refine later.

- `dev-tools`: code, git, CI/CD, package managers
- `data`: databases, file systems, blob storage
- `productivity`: notes, calendars, email, docs
- `web`: browsers, scrapers, search
- `ai`: embeddings, vector stores, model gateways
- `infra`: cloud, containers, observability
- `other`

## What makes a server worth adding

We aim for a *curated* catalog, not an exhaustive one. Good candidates:

- ✅ Actively maintained (commits in the last 3 months)
- ✅ Clear license (MIT, Apache-2.0, AGPL, etc.)
- ✅ Documented configuration (knows its own env vars)
- ✅ Works on macOS *and* Linux

Likely-to-reject:

- ❌ Single-author abandoned repos with no commits in a year
- ❌ No license file
- ❌ Embeds hardcoded credentials in source
- ❌ Duplicates an existing catalog entry without meaningful difference

## Updating an existing server

PRs welcome to bump versions, fix descriptions, add tags, or mark a server unmaintained.

## Questions?

Open a [Discussion](../../discussions) or file an [Add-a-server issue](../../issues/new?template=add-server.yml).
