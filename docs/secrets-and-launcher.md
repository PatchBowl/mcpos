# Secrets and the launcher

How mcpOS keeps API keys out of client config files, and what happens when an
AI client starts a server.

## The short version

```bash
mcpos serve                                          # the local service, 127.0.0.1:7337
mcpos secrets set github GITHUB_PERSONAL_ACCESS_TOKEN  # type it at a hidden prompt
mcpos settings set filesystem ALLOWED_DIRECTORIES ~/code ~/notes
mcpos run github                                     # what a client config runs
```

A client config entry written by `mcpos install` looks like this, with no key in
it (see [client-adapters.md](client-adapters.md)):

```json
{ "command": "mcpos", "args": ["run", "github"] }
```

## Where secrets live

- **One SQLite file**, `mcpos.db`, in the data directory (on macOS
  `~/Library/Application Support/mcpOS`, on Windows `%APPDATA%\mcpOS`, on Linux
  `~/.local/share/mcpos`; `MCPOS_DATA_DIR` overrides it). The directory is
  owner-only (700) and the files in it are owner-only (600).
- **Each value is encrypted with AES-256-GCM** and a fresh random IV. The server
  id and key name are bound in as additional data, so a ciphertext copied into
  another slot will not decrypt.
- **The master key** is 32 random bytes, one per install. It lives in the OS
  keychain (macOS Keychain, Windows Credential Manager, libsecret on Linux), or
  in `MCPOS_MASTER_KEY` on servers and in Docker. There is no key file on disk.
  `mcpos secrets generate-key` prints a new key for `MCPOS_MASTER_KEY`.
- **Fails closed.** If a vault already holds secrets and its key is missing or
  different, mcpOS refuses to start rather than making a new key that would
  orphan them.

## Commands

| Command | What it does |
|---|---|
| `mcpos secrets list <id>` | Names, types, whether each is set, and when. Never values. |
| `mcpos secrets set <id> <KEY>` | Stores a value from a hidden prompt, or from stdin when piped. Values are never taken as arguments, so they stay out of shell history. |
| `mcpos secrets rotate <id> <KEY>` | Replaces a stored value and records when. |
| `mcpos secrets delete <id> <KEY>` | Removes it. |
| `mcpos secrets rotate-key` | Re-encrypts every secret under a new master key (keychain installs). |
| `mcpos settings set <id> <KEY> <value...>` | Non-secret inputs such as paths and URLs. `~` is expanded. |

Only keys a server's catalogue entry declares can be set.

## What `mcpos run <id>` does

1. Finds the service through the API token in the data directory. If mcpOS is
   not running, it stops with a message saying so. It never starts a server
   without its secrets.
2. Asks the service to plan the launch. The service checks that every required
   secret and setting is present; if not, it lists each missing one with the
   command that sets it.
3. Starts the pinned server with the secrets in its environment. Settings fill
   the `${KEY}` placeholders in its arguments or go into its environment.
   Secrets are never put in arguments, where other users could see them in the
   process list. mcpOS's own variables, `MCPOS_MASTER_KEY` among them, are
   removed from the server's environment.
4. Passes stdin and stdout straight through: that is the MCP channel between
   the client and the server. `mcpos run` itself never writes to stdout.
5. Copies the server's stderr to its own stderr (clients keep it in their logs)
   and to the service, with any secret value replaced by `[redacted]`.
6. Reports start, process id, exit code or signal. `mcpos runs` and
   `mcpos logs <id>` show them; mcpOS keeps the newest 1,000 log lines per
   server.

## The local service

- Hono, bound to `127.0.0.1` only, port 7337 (`MCPOS_PORT` or `--port` to
  change it).
- Every route except `/api/health` needs the bearer token from the `api-token`
  file in the data directory, compared in constant time.
- Requests whose `Host` is not localhost are refused, which stops DNS rebinding
  from a web page.
- The only route that returns secret values is the launch route `mcpos run`
  calls. Listing routes return names and dates. Nothing logs a value.
