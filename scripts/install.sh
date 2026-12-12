#!/bin/sh
# Installs the mcpos binary for macOS or Linux from a GitHub release.
#
#   curl -fsSL https://raw.githubusercontent.com/PatchBowl/mcpos/main/scripts/install.sh | sh
#
# Options, as environment variables:
#   MCPOS_VERSION      a release such as 0.1.0 (default: the latest release)
#   MCPOS_INSTALL_DIR  where to put mcpos (default: ~/.local/bin)
#
# The download is checked against the release's SHA256SUMS before it is
# installed. Nothing needs root, and nothing outside MCPOS_INSTALL_DIR changes.
# Windows: use scripts/install.ps1.
set -eu

repo="PatchBowl/mcpos"
install_dir="${MCPOS_INSTALL_DIR:-$HOME/.local/bin}"
version="${MCPOS_VERSION:-}"

fail() {
  echo "mcpos install: $*" >&2
  exit 1
}

case "$(uname -s)" in
  Darwin) os="darwin" ;;
  Linux) os="linux" ;;
  *) fail "unsupported system $(uname -s). On Windows, use install.ps1." ;;
esac

case "$(uname -m)" in
  x86_64 | amd64) arch="x64" ;;
  arm64 | aarch64) arch="arm64" ;;
  *) fail "unsupported processor $(uname -m)" ;;
esac
# A shell running under Rosetta reports x86_64 on an Apple silicon Mac.
if [ "$os" = "darwin" ] && [ "$arch" = "x64" ] && [ "$(sysctl -n hw.optional.arm64 2> /dev/null || echo 0)" = "1" ]; then
  arch="arm64"
fi
if [ "$os" = "linux" ] && [ -e /etc/alpine-release ]; then
  fail "Alpine (musl) is not supported yet; use the Docker image ghcr.io/patchbowl/mcpos"
fi

if [ -n "$version" ]; then
  version="${version#v}"
  base="https://github.com/$repo/releases/download/v$version"
else
  base="https://github.com/$repo/releases/latest/download"
fi

file="mcpos-$os-$arch"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT INT TERM

download() {
  if command -v curl > /dev/null 2>&1; then
    curl -fsSL --proto '=https' --tlsv1.2 -o "$2" "$1"
  elif command -v wget > /dev/null 2>&1; then
    wget -q --https-only -O "$2" "$1"
  else
    fail "needs curl or wget"
  fi
}

echo "Downloading $file${version:+ $version}..."
download "$base/$file" "$work/$file" || fail "could not download $base/$file"
download "$base/SHA256SUMS" "$work/SHA256SUMS" || fail "could not download $base/SHA256SUMS"

expected="$(awk -v f="$file" '$2 == f { print $1 }' "$work/SHA256SUMS")"
[ -n "$expected" ] || fail "SHA256SUMS has no entry for $file"
if command -v sha256sum > /dev/null 2>&1; then
  actual="$(sha256sum "$work/$file" | awk '{ print $1 }')"
elif command -v shasum > /dev/null 2>&1; then
  actual="$(shasum -a 256 "$work/$file" | awk '{ print $1 }')"
else
  fail "needs sha256sum or shasum to check the download"
fi
[ "$expected" = "$actual" ] || fail "checksum mismatch for $file: expected $expected, got $actual. Nothing was installed."

mkdir -p "$install_dir"
chmod 755 "$work/$file"
mv -f "$work/$file" "$install_dir/mcpos"
echo "Installed $("$install_dir/mcpos" --version 2> /dev/null || echo mcpos) to $install_dir/mcpos"

case ":$PATH:" in
  *":$install_dir:"*) ;;
  *)
    echo
    echo "$install_dir is not on your PATH. Add this line to your shell profile:"
    echo "  export PATH=\"$install_dir:\$PATH\""
    ;;
esac
echo
echo "Next: mcpos serve (keep it running), then mcpos ui. See https://github.com/$repo#readme"
