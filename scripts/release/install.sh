#!/bin/sh
# The first statement of the script, so a stream cut anywhere after it is noticed (see the header below).
# Set by main as its first act. Still 0 when the shell reaches the end of the stream without ever running main.
fy_install_started=0
trap 'if [ "${fy_install_started}" != 1 ]; then echo "❌ the installer download was cut short, so nothing was installed. Run it again." >&2; exit 1; fi' EXIT

# POSIX sh on purpose: the documented one-liner is `curl ... | sh`, and sh is dash on Debian/Ubuntu. No
# bashisms here (no [[ ]], arrays, pipefail, local). `| bash` works too.
set -eu

# One-line installer served from the GitHub release:
#   curl -fsSL https://github.com/kirinnee/ferretry/releases/latest/download/install.sh | sh
# The rolling 5.0 test build is picked with CHANNEL=preview (an exact tag, such as a v5.0.0-rc.N, with VERSION=<tag>):
#   curl -fsSL https://github.com/kirinnee/ferretry/releases/download/v5-preview/install.sh | CHANNEL=preview sh
# That build is replaced on every green build of rebuild/5.0-after (scripts/release/preview.sh); running this again takes
# the newest. It is UNSIGNED (checksums only) and the installer says so, and which commit it installed.
#
# What it does, in order: checks the host tools a fresh machine may lack (tmux, git), downloads and
# SHA-256-checks the release archive, copies every executable into BIN_DIR, installs the user service
# under that daemon, and prints the pairing link. It never installs system packages and never edits a
# shell rc file: it prints the one line to run instead.
#
# A TRUNCATED DOWNLOAD DOES NOTHING. Everything that touches the machine lives inside `main`, and `main`
# is called on the LAST line. A shell reads a piped script as it arrives, so a stream cut anywhere either
# fails to parse (a half-read function runs nothing) or ends before the call; in the second case the
# EXIT trap below says so and exits 1. Never move the call, and never add a command after it.
#
# REPO carries the product name and BINARY carries the archive prefix. Both are rewritten by
# scripts/local/rename.sh when either changes. Executable names themselves are taken from the
# verified archive so a normal install receives every shipped binary, including the daemon.

# ---- host tools -------------------------------------------------------------------------------------------

# The one-line command that installs a package on this host, or the sentence to use when it is not known.
package_line() {
  if [ "${os}" = "darwin" ]; then
    if command -v brew >/dev/null 2>&1; then
      echo "brew install $1"
    else
      echo "brew install $1   (Homebrew itself is at https://brew.sh)"
    fi
  elif command -v apt-get >/dev/null 2>&1; then
    echo "sudo apt install $1"
  elif command -v dnf >/dev/null 2>&1; then
    echo "sudo dnf install $1"
  elif command -v yum >/dev/null 2>&1; then
    echo "sudo yum install $1"
  elif command -v pacman >/dev/null 2>&1; then
    echo "sudo pacman -S $1"
  elif command -v zypper >/dev/null 2>&1; then
    echo "sudo zypper install $1"
  elif command -v apk >/dev/null 2>&1; then
    echo "sudo apk add $1"
  else
    echo "install $1 with your package manager"
  fi
}

# A git that will run. On a Mac with no command line tools, /usr/bin/git is a stub that pops up an install
# dialog, so ask xcode-select BEFORE ever running it.
git_is_usable() {
  git_path="$(command -v git 2>/dev/null || true)"
  [ -n "${git_path}" ] || return 1
  if [ "${os}" = "darwin" ] && [ "${git_path}" = "${MAC_GIT_SHIM}" ] && ! xcode-select -p >/dev/null 2>&1; then
    return 1
  fi
  return 0
}

# Stops with every missing tool named once, each with the line that fixes it, so one re-run is enough.
preflight() {
  failed=0
  if ! command -v tmux >/dev/null 2>&1; then
    echo "❌ tmux is missing. ${BINARY} runs every Claude Code and Codex ferret inside tmux." >&2
    echo "   Install it:  $(package_line tmux)" >&2
    failed=1
  fi
  if ! git_is_usable; then
    echo "❌ git is missing. Projects and the board need it." >&2
    if [ "${os}" = "darwin" ]; then
      echo "   Install it:  xcode-select --install" >&2
    else
      echo "   Install it:  $(package_line git)" >&2
    fi
    failed=1
  fi
  if [ "${failed}" -ne 0 ]; then
    echo "   Then run this installer again. (To install only the programs, set FY_INSTALL_SKIP_PREFLIGHT=1.)" >&2
    exit 1
  fi
  echo "✅ tmux and git are present"
}

# Checks one downloaded file in ${tmp} against its line in checksums.txt, and stops the install when it is not there
# or does not match.
verify_file() {
  (
    cd "${tmp}"
    expected="$(grep " $1\$" checksums.txt | awk '{print $1}' || true)"
    if [ -z "${expected}" ]; then
      echo "❌ no checksum entry for $1" >&2
      exit 1
    fi
    if command -v sha256sum >/dev/null 2>&1; then
      printf '%s  %s\n' "${expected}" "$1" | sha256sum -c -
    else
      actual="$(shasum -a 256 "$1" | awk '{print $1}')"
      if [ "${actual}" != "${expected}" ]; then
        echo "❌ checksum mismatch" >&2
        exit 1
      fi
    fi
  )
}

# Print how to put BIN_DIR on PATH, when it is not already. A `curl | sh` shell rarely has it (a Mac never does
# by default), so this is said plainly instead of leaving a person with "command not found".
path_hint() {
  case ":${PATH}:" in
  *":${BIN_DIR}:"*) return 0 ;;
  esac
  case "${SHELL:-}" in
  */fish)
    echo "📝 ${BIN_DIR} is not on your PATH. Run this once, then open a new terminal:"
    echo "     fish_add_path \"${BIN_DIR}\""
    return 0
    ;;
  */zsh) hint_rc='.zshrc' ;;
  */bash)
    if [ "${os}" = "darwin" ]; then hint_rc='.bash_profile'; else hint_rc='.bashrc'; fi
    ;;
  *) hint_rc='.profile' ;;
  esac
  echo "📝 ${BIN_DIR} is not on your PATH. Run this once, then open a new terminal:"
  echo "     echo 'export PATH=\"${BIN_DIR}:\$PATH\"' >> \$HOME/${hint_rc}"
}

# A Linux user service stops at logout unless lingering is on. Said only when it is known to be off.
linger_hint() {
  [ "${os}" = "linux" ] || return 0
  command -v loginctl >/dev/null 2>&1 || return 0
  linger_user="${USER:-$(id -un)}"
  linger_state="$(loginctl show-user "${linger_user}" -p Linger 2>/dev/null || true)"
  [ "${linger_state}" = "Linger=no" ] || return 0
  echo "📝 On a server that you log out of, the daemon stops with your session. To keep it running:"
  echo "     loginctl enable-linger \"${linger_user}\""
}

# ---- the install ------------------------------------------------------------------------------------------

main() {
  fy_install_started=1

  # REPO and BINARY: see the header. The daemon is named after the CLI plus "d" (the archive ships it beside the CLI).
  REPO="kirinnee/ferretry"
  BINARY="fy"
  DAEMON="${BINARY}d"

  VERSION="${VERSION:-latest}"
  # stable = the newest full release; preview = the rolling 5.0 test build, a pre-release that is replaced on every green
  # build of rebuild/5.0-after. PREVIEW_TAG is scripts/release/preview.sh's tag, spelled once more here because the
  # installer is one file that must run alone; scripts/release/tests/preview.test.ts holds the two together.
  CHANNEL="${CHANNEL:-stable}"
  PREVIEW_TAG="v5-preview"
  BIN_DIR="${BIN_DIR:-${HOME}/.local/bin}"

  # Switches. Each defaults to doing the whole install; set one to 0 to stop earlier.
  INSTALL_SERVICE="${FY_INSTALL_SERVICE:-1}"
  INSTALL_PAIR="${FY_INSTALL_PAIR:-1}"
  SKIP_PREFLIGHT="${FY_INSTALL_SKIP_PREFLIGHT:-0}"

  # Where the release files come from. Only a test changes this.
  RELEASES_URL="${FY_INSTALL_RELEASES_URL:-https://github.com/${REPO}/releases}"
  # macOS ships /usr/bin/git as a stub that opens a GUI install dialog until the command line tools exist.
  MAC_GIT_SHIM="${FY_INSTALL_MAC_GIT_SHIM:-/usr/bin/git}"

  os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  case "${os}" in
  linux | darwin) ;;
  *)
    echo "❌ unsupported OS: ${os}" >&2
    exit 1
    ;;
  esac

  case "$(uname -m)" in
  x86_64 | amd64) arch="amd64" ;;
  aarch64 | arm64) arch="arm64" ;;
  *)
    echo "❌ unsupported architecture: $(uname -m)" >&2
    exit 1
    ;;
  esac

  # Only darwin arm64 ships (no Intel mac) — fail clearly instead of 404ing on a missing archive.
  if [ "${os}" = "darwin" ] && [ "${arch}" = "amd64" ]; then
    echo "❌ Intel macOS is not supported (arm64 only)" >&2
    exit 1
  fi

  case "${CHANNEL}" in
  stable | preview) ;;
  *)
    echo "❌ CHANNEL must be 'stable' or 'preview', got '${CHANNEL}'" >&2
    exit 1
    ;;
  esac

  if [ "${SKIP_PREFLIGHT}" != "1" ]; then
    preflight
  fi

  # ---- which release ----

  tmp="$(mktemp -d)"
  trap 'rm -rf "${tmp}"' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM

  if [ "${VERSION}" = "latest" ] && [ "${CHANNEL}" = "preview" ]; then
    VERSION="${PREVIEW_TAG}"
  fi
  if [ "${VERSION}" = "${PREVIEW_TAG}" ]; then
    echo "🧪 test build: the rolling 5.0 preview (${PREVIEW_TAG}), replaced on every green build of rebuild/5.0-after"
    echo "⚠️  unsigned: it is checked against its checksums only, carries no release signature and does not update itself."
    echo "    Run this installer again to take the newest build."
  fi

  archive="${BINARY}_${os}_${arch}.tar.gz"

  if [ "${VERSION}" = "latest" ]; then
    base="${RELEASES_URL}/latest/download"
  else
    base="${RELEASES_URL}/download/${VERSION}"
  fi

  echo "⬇️  downloading ${archive} ..."
  curl -fsSL --connect-timeout 30 --max-time 600 "${base}/${archive}" -o "${tmp}/${archive}"
  curl -fsSL --connect-timeout 30 --max-time 600 "${base}/checksums.txt" -o "${tmp}/checksums.txt"

  echo "🔐 verifying checksum ..."
  verify_file "${archive}"
  echo "✅ checksum verified"

  # The preview says which commit it is: preview.txt is covered by the same checksums, so the line printed is the one built.
  preview_commit=""
  if [ "${VERSION}" = "${PREVIEW_TAG}" ]; then
    curl -fsSL --connect-timeout 30 --max-time 60 "${base}/preview.txt" -o "${tmp}/preview.txt"
    verify_file preview.txt
    preview_commit="$(awk -F= '$1 == "commit" { print $2 }' "${tmp}/preview.txt" | grep -E '^[0-9a-f]{40}$' || true)"
    if [ -z "${preview_commit}" ]; then
      echo "❌ preview.txt names no commit" >&2
      exit 1
    fi
  fi

  echo "📦 installing to ${BIN_DIR} ..."
  mkdir -p "${BIN_DIR}"
  contents="${tmp}/contents"
  mkdir -p "${contents}"
  tar -xzf "${tmp}/${archive}" -C "${contents}"

  installed=""
  installed_count=0
  for artifact in "${contents}"/*; do
    if [ -f "${artifact}" ] && [ -x "${artifact}" ]; then
      binary="$(basename "${artifact}")"
      install -m 0755 "${artifact}" "${BIN_DIR}/${binary}"
      installed="${installed} ${binary}"
      installed_count=$((installed_count + 1))
    fi
  done
  if [ "${installed_count}" -lt 2 ]; then
    echo "❌ archive must contain the CLI and daemon executables" >&2
    exit 1
  fi

  echo "✅ installed${installed} to ${BIN_DIR}"
  if [ -n "${preview_commit}" ]; then
    echo "🧪 installed the 5.0 test build at commit ${preview_commit}"
  fi

  # ---- after the copy ----

  if [ "${INSTALL_SERVICE}" != "1" ]; then
    echo "ℹ️  skipped the daemon service (FY_INSTALL_SERVICE=${INSTALL_SERVICE})."
    path_hint
    return 0
  fi

  # Everything below runs from BIN_DIR by absolute path. stdin is closed so nothing here can read the rest of
  # this script off the `curl | sh` pipe.
  cli="${BIN_DIR}/${BINARY}"
  daemon="${BIN_DIR}/${DAEMON}"
  if [ ! -x "${daemon}" ]; then
    echo "❌ the archive had no ${DAEMON} executable, so there is no daemon to install as a service." >&2
    exit 1
  fi

  echo "🚀 installing the daemon service ..."
  # FY_DAEMON_BIN: the CLI finds the daemon only there or on PATH, and BIN_DIR is usually on neither. BIN_DIR also
  # goes first on the service's PATH (frozen into the unit now) so a ferret can run the CLI.
  if ! PATH="${BIN_DIR}:${PATH}" FY_DAEMON_BIN="${daemon}" "${cli}" daemon install </dev/null; then
    echo "❌ the programs are installed, but the daemon service did not start." >&2
    echo "   Look at why with:  FY_DAEMON_BIN=\"${daemon}\" ${cli} daemon install" >&2
    exit 1
  fi

  path_hint
  linger_hint

  if [ "${INSTALL_PAIR}" != "1" ]; then
    echo "ℹ️  skipped pairing (FY_INSTALL_PAIR=${INSTALL_PAIR}). Run  ${cli} pair  when you are ready."
    return 0
  fi

  # At a terminal, stay and report the scan; with no terminal, print the link and return.
  echo "📱 pairing your phone ..."
  if [ -t 1 ]; then
    pair_ok=0
    "${cli}" pair </dev/null || pair_ok=1
  else
    pair_ok=0
    "${cli}" pair --no-wait </dev/null || pair_ok=1
  fi
  if [ "${pair_ok}" -ne 0 ]; then
    echo "❌ the daemon is running, but no pairing link could be made. Try again with:  ${cli} pair" >&2
    exit 1
  fi

  # This is a real build: the phone must pair first, and the app then asks for a passkey.
  echo "✅ Next: pair your phone, then set up a passkey."
}

main "$@"
