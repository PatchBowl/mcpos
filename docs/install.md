# Installing mcpOS

mcpOS is one binary, `mcpos`, for macOS (Apple silicon and Intel), Linux (x64
and arm64) and Windows (x64). It runs on the same machine as your AI clients.
There is no account, and nothing leaves the machine.

## Install script

macOS or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/PatchBowl/mcpos/main/scripts/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/PatchBowl/mcpos/main/scripts/install.ps1 | iex
```

The script downloads the binary for your platform from the latest GitHub
release and checks it against the release's `SHA256SUMS` before installing it.
Nothing needs root or administrator rights.

| Variable | Default | |
| --- | --- | --- |
| `MCPOS_VERSION` | the latest release | A release such as `0.1.0`. |
| `MCPOS_INSTALL_DIR` | `~/.local/bin`, or `%LOCALAPPDATA%\Programs\mcpos` on Windows | Where `mcpos` goes. The Windows script adds it to your user `PATH`. |

To read the script first, download it, read it, then run it with `sh install.sh`.

Then start the service and open the UI:

```bash
mcpos serve      # keep this running
mcpos ui         # in another terminal
```

Linux with musl (Alpine) is not supported yet; use the Docker image.

## Download by hand

Every release has these files:

| File | |
| --- | --- |
| `mcpos-darwin-arm64`, `mcpos-darwin-x64` | macOS |
| `mcpos-linux-x64`, `mcpos-linux-arm64` | Linux (glibc) |
| `mcpos-windows-x64.exe` | Windows |
| `SHA256SUMS` | SHA-256 of each binary |
| `SHA256SUMS.sigstore.json` | Sigstore signature of `SHA256SUMS` |
| `mcpos-sbom.spdx.json` | Software bill of materials (SPDX) |

Rename the binary to `mcpos` (or `mcpos.exe`), make it executable and put it
on your `PATH`. A macOS binary downloaded in a browser is quarantined, so
macOS will refuse to open it; clear that with
`xattr -d com.apple.quarantine mcpos`, or use the install script, which
downloads with curl and is not affected.

### Checking a download

1. The checksum:

   ```bash
   sha256sum -c SHA256SUMS --ignore-missing     # macOS: shasum -a 256 -c SHA256SUMS --ignore-missing
   ```

2. That `SHA256SUMS` was signed by this repository's release workflow, with
   [cosign](https://docs.sigstore.dev/cosign/system_config/installation/):

   ```bash
   cosign verify-blob SHA256SUMS \
     --bundle SHA256SUMS.sigstore.json \
     --certificate-identity-regexp '^https://github\.com/PatchBowl/mcpos/\.github/workflows/release\.yml@refs/tags/v' \
     --certificate-oidc-issuer https://token.actions.githubusercontent.com
   ```

3. Where a binary was built, with the GitHub CLI:

   ```bash
   gh attestation verify mcpos-linux-x64 --repo PatchBowl/mcpos
   ```

The binaries are not signed with an Apple Developer ID or a Windows
Authenticode certificate. macOS binaries carry an ad-hoc signature, which
Apple silicon requires to run them at all.

## Docker

The image `ghcr.io/patchbowl/mcpos` runs `mcpos serve` for linux/amd64 and
linux/arm64, with Node and uv inside so `mcpos test` and `mcpos doctor` can
start servers. Data lives in the `/data` volume.

There is no OS keychain in a container, so the vault's master key comes from
`MCPOS_MASTER_KEY`. Generate one once and keep it somewhere safe, such as a
password manager: it decrypts every secret in the volume, and without it they
cannot be read.

```bash
export MCPOS_MASTER_KEY="$(docker run --rm ghcr.io/patchbowl/mcpos secrets generate-key)"
curl -fsSLO https://raw.githubusercontent.com/PatchBowl/mcpos/main/docker-compose.yml
docker compose up -d
docker compose exec mcpos mcpos ui --no-open     # prints a sign-in link
```

The compose file publishes port 7337 on the host's `127.0.0.1` only. Inside
the container the service listens on every address (`MCPOS_HOST=0.0.0.0`) so
Docker can forward to it; requests must still be addressed to localhost and
carry the API token. Do not publish the port on a public address. On a remote
server, reach the UI through an SSH tunnel:

```bash
ssh -L 7337:127.0.0.1:7337 you@your-server
```

then open the sign-in link on your own machine.

v0.1 is local first: AI clients start servers with `mcpos run`, which needs
the service on the same machine. A container is useful for the vault, the UI
and checking servers, and for running mcpOS next to clients on a server.

Tags: `0.1.0` (one release), `0.1` (newest patch of 0.1) and `latest` (newest
stable release).

## Building from source

Needs [Bun](https://bun.sh) (the version in `package.json`).

```bash
bun install
bun run build:ui
bun scripts/build.ts --outfile dist/mcpos          # this platform
bun scripts/release.ts --version 0.1.0             # every platform, into dist/release
docker build -t mcpos .                            # the image
```

Without `--version` a build reports `0.0.0`.

## Releasing (maintainers)

1. Make sure `main` is green.
2. Tag and push: `git tag v0.1.0 && git push origin v0.1.0`. A tag with a
   suffix, such as `v0.1.0-rc.1`, makes a prerelease and its image gets no
   `latest` or `0.1` tag.
3. The Release workflow builds every binary on one Linux runner, smoke tests
   the Linux one, signs `SHA256SUMS`, records build provenance and an SBOM, and
   opens a **draft** release with the files attached. It also pushes the
   Docker image, which goes live as soon as the job finishes.
4. Read the draft's notes, then publish it. The install script's "latest"
   only sees published releases.

The first image push creates the `mcpos` package on ghcr.io as private. Make
it public once, in the package's settings on GitHub.
