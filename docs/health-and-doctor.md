# Health, tests and doctor

How to see which servers are running, which crashed and why, check that a
server answers, and find what is stopping a server from starting.

## The short version

```bash
mcpos status                 # every server: running, stopped or crashed
mcpos status github          # one server in detail, with its recent log lines
mcpos test github            # start it, run the MCP handshake, list its tools
mcpos doctor                 # everything that would stop a server from starting
mcpos logs github            # its newest stderr and lifecycle lines
```

## `mcpos status`

```
SERVER      STATE     UPTIME   LAST START           EXIT  CRASHES 24H/ALL
filesystem  running   4m 10s   2026-12-11 09:12:03  -     0/0
github      crashed   -        2026-12-11 09:01:44  1     2/3
time        never     -        -                    -     0/0
```

- **running**: at least one run is live. Two clients using one server start it
  twice, and the state then reads `running x2`.
- **stopped**: the last run ended cleanly.
- **crashed**: the last run exited non-zero, died of a signal it was not asked to
  stop for, or could not start (a missing runtime, for example).
- **never**: installed but not started yet.

A stop the client asks for (it quits, or turns the server off) is not a crash:
`mcpos run` passes the client's signal on to the server and records that it was
asked. If a launcher is killed outright and cannot report its exit, mcpOS
notices that its process is gone and marks the run as failed, with a reason that
says so. Process ids are only checked on the machine that started the run, so a
launcher on the host talking to mcpOS in Docker is not mistaken for a lost one.

`mcpos status <id>` adds the exit code or signal, the error, the newest stderr
line and the last ten log lines. mcpOS keeps the newest 1,000 log lines per
server, with secret values replaced by `[redacted]`. Both forms take `--json`.

## `mcpos test <id>`

Starts the server the way a client would, with its secrets and settings, and
runs the MCP handshake over stdio: `initialize`, then `tools/list` (every page).

```
github passed: github-mcp-server 2.3.0, MCP 2025-11-25
  initialize answered in 812ms; 41 tools listed by 905ms (1.0s in all)

Tools:
  create_issue        Create a new issue in a GitHub repository.
  ...
```

- `--timeout <s>` sets how long to wait for each answer (60 seconds by default;
  the first `npx` or `docker` start may download the server).
- If the server exits, answers with an error, or does not answer in time, the
  test fails and prints the last lines the server wrote to stderr.
- The test is recorded as a run, so it shows in `status` and `logs`. A passing
  test that mcpOS ends is a clean stop; a failing one counts as a crash.
- `--json` prints the result, timings and tools for scripts.

## `mcpos doctor`

Read-only: it reports and suggests a fix, and changes nothing. It exits 1 when
any check fails, so it can gate a script.

| Check | Fails or warns when |
|---|---|
| mcpOS service | it is not running (a failure once servers are installed: clients cannot start them) |
| Installed servers | an installed server is no longer in the catalogue |
| Catalogue | the cached catalogue could not be read |
| Runtime `npx`, `uvx`, `docker`... | a runtime an installed server needs is not found |
| Docker engine | Docker is installed but not answering |
| Inputs | a required secret or setting is not set (lists the commands to set them) |
| Each AI client | its config cannot be read, or mcpOS's entries were edited, removed or left over outside mcpOS |
| Crashes | a server crashed in the last 24 hours (with the last reason) |
| Data directory permissions | the data directory or its files are readable by others (macOS, Linux) |

### Runtimes and desktop apps

Desktop apps on macOS start with a short PATH (`/usr/bin:/bin:/usr/sbin:/sbin`),
so `npx` installed by Homebrew, nvm or Volta is often missing from the PATH a
client hands to `mcpos run`. The launcher therefore looks on the PATH first and
then in the usual install folders: `/opt/homebrew/bin`, `/usr/local/bin`,
`~/.local/bin`, `~/.bun/bin`, `~/.volta/bin`, `~/.cargo/bin`, `/snap/bin` and
the newest nvm Node. When it finds a runtime there, it puts that folder first
on the server's PATH too, because `npx` needs `node` beside it. Doctor reports
a runtime found this way as fine, and says where it was found.
