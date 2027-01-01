#!/bin/sh
# Keep the invocation last so a partial download cannot start installation.
install_pclaude() {
  set -eu

  os=$(uname -s)
  arch=$(uname -m)
  case "$os-$arch" in
    Darwin-arm64) target=darwin-arm64 ;;
    Darwin-x86_64) target=darwin-x64 ;;
    Linux-aarch64|Linux-arm64) target=linux-arm64 ;;
    Linux-x86_64|Linux-amd64) target=linux-x64 ;;
    *) echo "pclaude does not support $os on $arch." >&2; exit 1 ;;
  esac

  bin="${HOME:?Set HOME before installing pclaude}/.local/bin"
  if [ -d "$bin/pclaude" ] || [ -L "$bin/pclaude" ]; then
    echo "Refusing to replace a directory or symlink at $bin/pclaude." >&2
    exit 1
  fi
  mkdir -p "$bin"
  # Stage on the same filesystem so an interrupted update leaves the old binary intact.
  stage=$(mktemp -d "$bin/.pclaude.XXXXXXXX")
  trap 'rm -rf "$stage"' EXIT
  trap 'exit 1' HUP INT TERM
  cd "$stage"

  base=https://github.com/prvious/claude-auto-review/releases/latest/download
  archive="pclaude-$target.tar.gz"
  echo "Downloading pclaude for $target..."
  for file in "$archive" "$archive.sha256"; do
    curl -qfsSL --proto '=https' --retry 2 --connect-timeout 15 -o "$file" "$base/$file"
  done

  if [ "$os" = Darwin ]; then
    checksum=$(shasum -a 256 "$archive")
  else
    checksum=$(sha256sum "$archive")
  fi
  if [ "$checksum" != "$(cat "$archive.sha256")" ]; then
    echo "SHA-256 verification failed for $archive. Installation stopped." >&2
    exit 1
  fi

  # Write only the expected member, ignoring paths and permissions in the archive.
  tar -xzOf "$archive" pclaude > pclaude.new
  test -s pclaude.new
  chmod 755 pclaude.new
  if [ "$os" = Darwin ]; then
    codesign --verify --strict pclaude.new
  fi
  mv -f pclaude.new "$bin/pclaude"
  echo "Installed $bin/pclaude"
  case ":${PATH:-}:" in
    *":$bin:"*) ;;
    *) echo 'To run pclaude by name, add ~/.local/bin to your PATH.' ;;
  esac
}

install_pclaude
