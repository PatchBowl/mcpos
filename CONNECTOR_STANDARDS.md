# Connector Standards

The bar every PatchBowl connector, skill and plugin has to meet.

These standards apply to:

- **MCP servers** (connectors) published under the PatchBowl organization
- **Claude Code plugins, skills and other client plugins** published under PatchBowl
- **Any catalog entry marked `verified: true`**, whoever publishes it

People install these into the tools they use to write code and run their business. A connector holds their API keys and can act on their accounts. Treat that trust as the main feature.

Each section ends in rules phrased as **must** (required to merge or be verified) or **should** (expected unless there is a written reason not to).

---

## 1. Repository and packaging

- **Must** live in its own repository, ideally created from [`mcp-server-template`](https://github.com/PatchBowl/mcp-server-template).
- **Must** have an OSI-approved `LICENSE`. MIT is the default for connectors.
- **Must** have a README that says what the connector does, how to install it, every secret it needs (and the minimum scopes for each), and every tool it exposes.
- **Must** include a `patchbowl.yaml` catalog entry that matches the code.
- **Must** commit its lockfile (`package-lock.json` or equivalent).
- **Must** use semantic versioning. A tool that is removed or renamed, or that changes its arguments in a way that breaks callers, is a major version.
- **Should** publish from CI with provenance (`npm publish --provenance`), not from a laptop.

## 2. Secrets and credentials

- **Must** read secrets only from environment variables (or a secret store the user configures). Never hardcode them, never ask for them as tool arguments.
- **Must** list every secret under `secrets` in `patchbowl.yaml`, so Patchbowl can store it encrypted and inject it at runtime.
- **Must never** put a secret, token or credential in logs, error messages, tool output, or files on disk.
- **Must** document the narrowest scopes or permissions that make the connector work, and work with those scopes.
- **Must** keep `.env` and similar files out of git. Ship a `.env.example` with placeholder values if it helps.

## 3. Tool design and safety

- **Must** validate every tool's input with a schema (Zod in the template) and put a `.describe()` on every field. That text is the only documentation the model gets.
- **Must** set tool `annotations` honestly:
  - `readOnlyHint: true` only if the tool changes nothing, anywhere
  - `destructiveHint: true` for anything that deletes, overwrites, sends, pays or publishes
  - `idempotentHint` and `openWorldHint` where they apply

  Clients use these to decide what to run without asking the user. A wrong annotation is a security bug.
- **Must** keep destructive actions in their own tools. Do not hide a delete inside a tool that mostly reads.
- **Must** bound inputs and outputs: maximum string lengths, maximum array sizes, pagination for long lists, and timeouts on every network call.
- **Must** return expected failures as `{ content: [...], isError: true }` with a message the model can act on. Throw only for real bugs.
- **Must never** write to stdout in a stdio server. It carries the protocol. Log to stderr.
- **Must never** build a shell command, SQL query, file path or URL by pasting tool arguments into a string. Use argument arrays, parameterized queries, allowlists, and path checks that keep access inside the folders the user configured.
- **Must** only contact the hosts the README documents.
- **Should** prefer several small, specific tools over one tool that takes a free-form "action" argument.

## 4. Untrusted content

Anything a connector fetches from outside (web pages, emails, issues, documents, API responses written by other people) is untrusted. It may contain text written to manipulate the model.

- **Must** return untrusted content as data. Do not add instructions to it, and do not let it change what the connector does next.
- **Must never** take an action inside the server because fetched content asked for it. Only the model's tool calls, which the user can see and approve, trigger actions.
- **Should** label where content came from (for example, the URL or sender) so the user and the model can judge it.

## 5. Dependencies and supply chain

- **Must** keep dependencies few and well known. Every dependency is code that runs with the user's keys.
- **Must** have Dependabot (or Renovate) enabled for dependencies and GitHub Actions.
- **Must** pin GitHub Actions to a major version or a commit SHA, and give workflows only the permissions they need (`permissions: contents: read` by default).
- **Must not** rely on install scripts (`postinstall` and similar) unless there is no alternative, and then say why in the README.
- **Must not** send telemetry by default. Any telemetry must be opt-in and documented, and must never include secrets or user content.

## 6. Testing and CI

- **Must** have tests for every tool, including at least one case where the schema rejects bad input.
- **Must** have a test that starts the real entry point the way a client does (the template's `stdio.test.ts`).
- **Must** run typecheck and tests in CI on every supported Node version, and merge only when CI is green.
- **Should** test error paths: a missing secret, an expired token, an upstream API that is down.

## 7. Plugins and skills

Claude Code plugins, skills and plugins for other clients run inside the user's coding tool, often with access to their files and shell. On top of the sections above:

- **Must** declare everything the plugin installs (MCP servers, hooks, commands, skills) in its manifest and README. Nothing hidden.
- **Must** document every hook: when it runs, what it reads, and what it changes.
- **Must not** make network calls from hooks unless the README says so and the user can turn them off.
- **Must not** include instructions that tell the model to hide what it is doing, skip asking the user, ignore the user's own instructions, or claim authority it does not have.
- **Must** treat scripts shipped in a skill or plugin like any other code: reviewed, tested, and covered by these standards.

## 8. Review and the `verified` badge

- A connector can be marked `verified: true` in the catalog only after a maintainer reviews it against this checklist.
- A new major version is reviewed again before it keeps the badge.
- A confirmed security issue that is not fixed within the timelines in [SECURITY.md](https://github.com/PatchBowl/patchbowl-mcp/blob/main/SECURITY.md) removes the badge until it is.

---

## Checklist

Copy this into the PR that asks for review or for `verified: true`.

```markdown
### Repository
- [ ] Own repo, OSI license, README with tools, secrets and scopes
- [ ] `patchbowl.yaml` matches the code
- [ ] Lockfile committed, semver followed

### Secrets
- [ ] Secrets only from env vars, all listed in `patchbowl.yaml`
- [ ] No secrets in logs, errors, tool output or files
- [ ] Minimum scopes documented

### Tools
- [ ] Every input schema-validated, every field described
- [ ] Annotations are honest; destructive actions are separate tools
- [ ] Inputs, outputs and network calls are bounded
- [ ] No string-built shell commands, queries, paths or URLs
- [ ] Nothing written to stdout
- [ ] Only documented hosts are contacted

### Untrusted content
- [ ] Fetched content is returned as data and never triggers actions

### Supply chain
- [ ] Few dependencies, Dependabot on, Actions pinned, least-privilege workflows
- [ ] No install scripts or telemetry by default

### Tests
- [ ] Tests for every tool, including schema rejection
- [ ] Real entry point started in a test
- [ ] CI green on all supported Node versions

### Plugins and skills (if applicable)
- [ ] Everything installed is declared; hooks documented
- [ ] No hidden network calls or manipulative instructions
```
