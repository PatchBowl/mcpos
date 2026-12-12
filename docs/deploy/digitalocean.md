# Run mcpOS on a DigitalOcean droplet

mcpOS v0.1 is local first: it runs on the same machine as your AI clients,
because each client starts its servers through `mcpos run`, which talks to the
mcpOS service on `127.0.0.1`. So put mcpOS on a server when your AI clients run
there too, for example:

- **Claude Code** in an SSH session on the droplet
- **VS Code Remote SSH** with Cline, whose MCP servers start on the remote side
- a development box you share between your laptop and your phone

If your AI clients run on your laptop, install mcpOS on your laptop instead:
[`docs/install.md`](../install.md).

> **Cost:** a `$6/mo` basic droplet (1 GB RAM) runs mcpOS and a handful of
> MCP servers. Servers that start browsers, such as Playwright, want 2 GB.

The service never listens on a public address, so there is no port to open, no
password and no TLS to set up. You reach the web UI through an SSH tunnel.

---

## 1. Create the droplet

- **Image:** Ubuntu 24.04 LTS (or any glibc Linux; Alpine is not supported yet)
- **Size:** Basic, 1 GB RAM / 1 vCPU (`$6/mo`)
- **Region:** closest to you
- **Authentication:** SSH key

Log in, and create a user for yourself if you only have `root`:

```bash
ssh root@<droplet-ip>
adduser dev && usermod -aG sudo dev
rsync --archive --chown=dev:dev ~/.ssh /home/dev
exit
ssh dev@<droplet-ip>
```

Everything below runs as that user, without `sudo`.

## 2. Install mcpOS and the runtimes

```bash
curl -fsSL https://raw.githubusercontent.com/PatchBowl/mcpos/main/scripts/install.sh | sh
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc
mcpos --version
```

MCP servers in the catalogue run with `npx` (Node), `uvx` (uv) or Docker.
Install the ones you need; `mcpos doctor` tells you which are missing.

```bash
curl -fsSL https://astral.sh/uv/install.sh | sh          # uvx
sudo apt-get install -y nodejs npm                       # npx (or use nvm for a newer Node)
```

## 3. Choose a master key

A server has no OS keychain, so the vault's key comes from `MCPOS_MASTER_KEY`.
Generate one and keep it in a file only you can read:

```bash
mkdir -p ~/.config/mcpos
(umask 077 && echo "MCPOS_MASTER_KEY=$(mcpos secrets generate-key)" > ~/.config/mcpos/env)
cat ~/.config/mcpos/env
```

**Copy that key into your password manager now.** It decrypts every secret
mcpOS stores, and without it they cannot be read, even from a backup.

## 4. Run the service with systemd

```bash
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/mcpos.service <<'EOF'
[Unit]
Description=mcpOS
After=network-online.target

[Service]
EnvironmentFile=%h/.config/mcpos/env
ExecStart=%h/.local/bin/mcpos serve
Restart=on-failure

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now mcpos
sudo loginctl enable-linger "$USER"     # keep it running when you log out
mcpos doctor
```

Only the service needs the key. `mcpos` commands in your shell, and the
`mcpos run` your AI clients start, ask the service.

## 5. Add servers

```bash
mcpos catalog list
mcpos secrets set github GITHUB_PERSONAL_ACCESS_TOKEN    # prompts, hidden
mcpos install github
mcpos test github
```

mcpOS writes each server into every AI client config it finds on the droplet,
such as `~/.claude.json` for Claude Code. If a client's config does not exist
yet, point mcpOS at it: `mcpos clients enable <client> --path <file>`.

## 6. Open the web UI

From your laptop, forward the port over SSH:

```bash
ssh -L 7337:127.0.0.1:7337 dev@<droplet-ip>
```

In that session run `mcpos ui --no-open`, and open the link it prints in your
laptop's browser. The link works once, within two minutes.

---

## Docker instead

The image `ghcr.io/patchbowl/mcpos` with [`docker-compose.yml`](../../docker-compose.yml)
runs the vault, the web UI and `mcpos test` in a container, with the port
published on the droplet's `127.0.0.1` only. In v0.1, AI clients on the droplet
itself cannot use a containerised mcpOS yet, so use the steps above when your
clients run there. Details: [`docs/install.md`](../install.md#docker).

## Updating

Run the install script again; it replaces the binary. Then
`systemctl --user restart mcpos`.

## Backups

Back up two things:

- **The data directory**, `~/.local/share/mcpos`: the database `mcpos.db`
  (installed servers, encrypted secrets, settings, health and logs) and the
  API token. Stop the service first, or copy with `sqlite3 mcpos.db ".backup ..."`,
  so the database is consistent.
- **The master key**, in your password manager, never next to the backup.

A DigitalOcean droplet backup or snapshot covers the data directory.

## Troubleshooting

- **`mcpos doctor`** is the first stop: it checks the service, runtimes,
  secrets and client configs, and prints a fix for each problem.
- **The service will not start:** `journalctl --user -u mcpos -n 50`. Most often
  the key is missing or wrong: `MCPOS_MASTER_KEY does not match the key this
  vault was created with` means the vault was made with another key.
- **A server fails in a client:** `mcpos logs <id>` shows its stderr;
  `mcpos test <id>` starts it outside the client.
- **The tunnel says the port is in use:** something on your laptop already uses
  7337 (perhaps mcpOS itself). Use `-L 7338:127.0.0.1:7337` and change the port
  in the link to 7338.

Need help? Ask in [Discussions](https://github.com/PatchBowl/mcpos/discussions)
or open an [issue](https://github.com/PatchBowl/mcpos/issues).
