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
#   curl -fsSL --connect-timeout 30 --max-time 600 https://github.com/kirinnee/ferretry/releases/download/v5-preview/install.sh | CHANNEL=preview bash
# An Ubuntu desktop has wget and no curl, and there it is the same line with wget; this script then installs curl itself:
#   wget -nv -O- https://github.com/kirinnee/ferretry/releases/download/v5-preview/install.sh | CHANNEL=preview sh
# That build is replaced when the app of a newer one goes live (scripts/release/preview.sh); running this again takes
# the newest. It is UNSIGNED (checksums only) and the installer says so, and which commit it installed.
#
# What it does, in order: checks the host tools a fresh machine may lack (curl, tmux), downloads and
# SHA-256-checks the release archive, copies every executable into BIN_DIR, installs the user service
# under that daemon, and prints the pairing link.
#
# It touches the system in exactly two ways, and each is behind ONE question that it asks first:
#   - a missing curl or tmux is installed with the host's package manager ("Install tmux now? [Y/n]"). The
#     command is printed and run in plain view; sudo asks for its password itself, on its own terminal, so a password
#     never passes through this script. Homebrew is never run with sudo, and Homebrew itself is never installed.
#   git is NOT asked for and never stops the install: only branches, worktrees and pull requests need it. When it is
#   missing the last lines say so, with the command for this system. On a Mac that means the installer never waits for
#   Apple's Command Line Tools (their /usr/bin/git is a stub, and RUNNING it opens a window; nothing here runs it).
#   - when BIN_DIR is not on PATH, one line is appended to the shell's startup file ("Add it to ~/.bashrc now? [Y/n]"),
#     and only if that file does not already hold exactly that line; fish gets `fish_add_path`.
# The answer is read from the terminal (/dev/tty), because this script itself arrives on stdin. Enter or y is yes;
# anything else is no, and then, like a run with no terminal, it only prints the line to run instead. FY_INSTALL_YES=1
# answers yes without asking. It never installs a package or edits a startup file without a yes. Any program it starts that could read stdin is given </dev/null.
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

# The one-line command that installs a package on this host, or the sentence to use when it is not known. The lines and their
# order are the table in packages/std/src/package-managers.ts (the system's own manager, then Homebrew, then Nix; a Mac reads
# only Homebrew and Nix); scripts/release/tests/package-managers.test.ts runs this function against that table.
package_line() {
  if [ "${os}" = "darwin" ]; then
    if command -v brew >/dev/null 2>&1; then
      echo "brew install $1"
    elif command -v nix >/dev/null 2>&1; then
      echo "nix profile install nixpkgs#$1"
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
  elif command -v brew >/dev/null 2>&1; then
    echo "brew install $1"
  elif command -v nix >/dev/null 2>&1; then
    echo "nix profile install nixpkgs#$1"
  else
    echo "install $1 with your package manager"
  fi
}

# Whether a git is there, for the closing line only. It never RUNS git: on a Mac with no command line tools, /usr/bin/git
# is a stub that pops up an install window, so xcode-select is asked and the stub is only looked for.
git_is_usable() {
  git_path="$(command -v git 2>/dev/null || true)"
  [ -n "${git_path}" ] || return 1
  if [ "${os}" = "darwin" ] && [ "${git_path}" = "${MAC_GIT_SHIM}" ] && ! xcode-select -p >/dev/null 2>&1; then
    return 1
  fi
  return 0
}

# One line, only when git is missing: it is optional. It OFFERS the line of the package manager that is there (package_line: brew, apt,
# dnf, yum, pacman, zypper, apk or nix) and runs nothing. On a Mac with neither Homebrew nor Nix the last way is Apple's Command Line
# Tools, said as what it is: large, and the stub /usr/bin/git is never run to find out.
git_hint() {
  git_is_usable && return 0
  git_line="$(package_line git)"
  case "${git_line}" in
  "brew install git   ("*) git_line="xcode-select --install (Apple's Command Line Tools, several hundred megabytes), or get Homebrew from https://brew.sh and run: brew install git" ;;
  "install git with your package manager") git_line="use your package manager to install git" ;;
  esac
  echo "ℹ️  git is optional: you need it only for projects with branches, worktrees and pull requests. To get it:  ${git_line}"
}

# ---- asking -----------------------------------------------------------------------------------------------

# The script itself arrives on stdin (`curl | sh`), so an answer is read from the terminal, never from stdin. The
# terminal is opened once, on fd 3; FY_INSTALL_TTY names another file for a test. Returns 1 when none can be opened.
open_terminal() {
  [ "${tty_open}" = 1 ] && return 0
  tty_file="${FY_INSTALL_TTY:-/dev/tty}"
  # Tried in a subshell first: a failed `exec` redirection ends a POSIX shell.
  if (exec 3<"${tty_file}") 2>/dev/null; then
    exec 3<"${tty_file}"
    tty_open=1
    return 0
  fi
  return 1
}

# Asks "<question> [Y/n]" and returns 0 only for Enter, y or yes. Anything else, and a closed terminal, is no.
# FY_INSTALL_YES=1 answers yes without asking. Returns 2 when there is nobody to ask (no terminal, no FY_INSTALL_YES).
confirm() {
  if [ "${ASSUME_YES}" = "1" ]; then
    echo "${1} yes (FY_INSTALL_YES=1)"
    return 0
  fi
  open_terminal || return 2
  printf '%s [Y/n] ' "${1}"
  answer=""
  if IFS= read -r answer <&3 || [ -n "${answer}" ]; then
    :
  else
    echo
    return 1
  fi
  case "$(printf '%s' "${answer}" | tr '[:upper:]' '[:lower:]')" in
  '' | y | yes) return 0 ;;
  *) return 1 ;;
  esac
}

# ---- the host tools ---------------------------------------------------------------------------------------

# Sets missing_curl and missing_tmux (1 = missing) and missing_names ("curl and tmux", "tmux", "curl" or ""). git is not here:
# it is optional (see git_hint).
find_missing() {
  missing_curl=0
  missing_tmux=0
  command -v curl >/dev/null 2>&1 || missing_curl=1
  command -v tmux >/dev/null 2>&1 || missing_tmux=1
  missing_names=""
  if [ "${missing_curl}" = 1 ] && [ "${missing_tmux}" = 1 ]; then
    missing_names="curl and tmux"
  elif [ "${missing_curl}" = 1 ]; then
    missing_names="curl"
  elif [ "${missing_tmux}" = 1 ]; then
    missing_names="tmux"
  fi
}

# Says each missing tool under the marker $1. $2 picks what is said: 0 = the plain sentence only, 1 = the sentence and
# the line that installs it, 2 = only the line (the sentence was already said, so it is never said twice).
say_missing() {
  if [ "${missing_curl}" = 1 ]; then
    [ "$2" = 2 ] || echo "$1 curl is missing. This installer downloads ${BINARY} with it."
    [ "$2" = 0 ] || echo "   Install curl:  $(package_line curl)"
  fi
  if [ "${missing_tmux}" = 1 ]; then
    [ "$2" = 2 ] || echo "$1 tmux is missing. ${BINARY} runs every Claude Code and Codex ferret inside tmux."
    [ "$2" = 0 ] || echo "   Install tmux:  $(package_line tmux)"
  fi
}

# How to go on after a refusal. Skipping the check is offered only when it would help: nothing downloads without curl.
say_run_again() {
  if [ "${missing_curl}" = 1 ]; then
    echo "   Then run this installer again." >&2
  else
    echo "   Then run this installer again. (To go on without this check, set FY_INSTALL_SKIP_PREFLIGHT=1: ferrets cannot start until tmux is here.)" >&2
  fi
}

# Today's refusal: every missing tool with the line that fixes it ($1 = 2: only the lines, the sentences were said), exit 1.
stop_with_lines() {
  say_missing "❌" "${1:-1}" >&2
  say_run_again
  exit 1
}

# Decides HOW this host could install the missing tools itself: sets pm (apt-get, dnf, yum, pacman, zypper, apk or
# brew) and elevate ("" for root, "sudo" otherwise). Returns 1 when it cannot, and the person is given the lines.
find_installer() {
  pm=""
  elevate=""
  if [ "${os}" = "darwin" ]; then
    # Every Mac ships curl, so one without it is no fresh machine: the person gets the line.
    [ "${missing_curl}" != 1 ] || return 1
    if [ "${missing_tmux}" = 1 ]; then
      command -v brew >/dev/null 2>&1 || return 1
      pm="brew"
    fi
    return 0
  fi
  for candidate in apt-get dnf yum pacman zypper apk; do
    if command -v "${candidate}" >/dev/null 2>&1; then
      pm="${candidate}"
      break
    fi
  done
  [ -n "${pm}" ] || return 1
  if [ "$(id -u)" != 0 ]; then
    if ! command -v sudo >/dev/null 2>&1; then
      # Not root and no sudo: this account cannot install programs, and "sudo apt install" would not help it.
      no_admin=1
      return 1
    fi
    elevate="sudo"
  fi
  return 0
}

# Sets pkgs to the names of the missing tools, as the package manager spells them.
want_pkgs() {
  pkgs=""
  [ "${missing_curl}" != 1 ] || pkgs="curl"
  [ "${missing_tmux}" != 1 ] || pkgs="${pkgs:+${pkgs} }tmux"
}

# For an account that cannot install programs: the one sentence, with the exact line an administrator runs as root.
# $1 = after: something already failed, so the words hold whether or not this account may install (it may be a sudo that
# refused one command, or a network that failed); otherwise the account is known not to be allowed.
say_ask_admin() {
  want_pkgs
  case "${pm}" in
  apt-get) admin_line="apt-get update && apt-get install -y ${pkgs}" ;;
  dnf | yum) admin_line="${pm} install -y ${pkgs}" ;;
  pacman) admin_line="pacman -S --noconfirm ${pkgs}" ;;
  zypper) admin_line="zypper --non-interactive install ${pkgs}" ;;
  *) admin_line="apk add ${pkgs}" ;;
  esac
  if [ "${1:-}" = after ]; then
    echo "❌ That did not work. If this account may not install programs, ask the person who looks after this computer to run:" >&2
  else
    echo "❌ This account may not install programs. Ask the person who looks after this computer to run:" >&2
  fi
  echo "     ${admin_line}" >&2
  say_run_again
}

# Runs one command in plain view, saying it first. sudo asks for the password on its own terminal, never through
# this script, and nothing here can read the rest of the script from stdin.
visible() {
  echo "   \$ ${elevate:+${elevate} }$*"
  if ${elevate} "$@" </dev/null; then
    return 0
  fi
  echo "❌ that command failed: ${elevate:+${elevate} }$*" >&2
  return 1
}

# Installs what find_missing found, by the manager find_installer chose. Returns 1 on the first failure.
install_missing() {
  if [ "${os}" = "darwin" ]; then
    if [ "${missing_tmux}" = 1 ]; then
      visible brew install tmux || return 1
    fi
    return 0
  fi
  want_pkgs
  # shellcheck disable=SC2086 # pkgs is a short list of fixed names that must split into words
  case "${pm}" in
  apt-get)
    # A stale repository fails the update and says nothing about the install, so try the install anyway.
    if ! visible apt-get update; then
      # sudo that refuses says nothing about the repository: ask it again, quietly and without a password prompt, and end
      # here if it still says no, so the person is never denied twice. Anything else is a repository, so the install may work.
      if [ "${elevate}" = "sudo" ] && ! sudo -n true </dev/null >/dev/null 2>&1; then
        return 1
      fi
      echo "ℹ️  apt-get update failed; trying the install anyway."
    fi
    visible apt-get install -y ${pkgs} || return 1
    ;;
  dnf | yum) visible "${pm}" install -y ${pkgs} || return 1 ;;
  pacman) visible pacman -S --noconfirm ${pkgs} || return 1 ;;
  zypper) visible zypper --non-interactive install ${pkgs} || return 1 ;;
  apk) visible apk add ${pkgs} || return 1 ;;
  esac
}

# tmux before 3.2 cannot run Ferretry (its session workers attach with `attach-session -f ignore-size`, new in 3.2; and
# before 3.1 there is no `source-file -`). From 3.2 to 3.6 it works but can lose every session at once when one is ended
# from outside Ferretry; 3.7 removes that. An answer this cannot read says nothing.
check_tmux_release() {
  tmux_label="$(tmux -V 2>/dev/null </dev/null | head -n 1 || true)"
  tmux_numbers="$(printf '%s' "${tmux_label}" | sed -n 's/^tmux [a-z-]*\([0-9][0-9]*\)\.\([0-9][0-9]*\).*/\1 \2/p')"
  [ -n "${tmux_numbers}" ] || return 0
  tmux_major="${tmux_numbers% *}"
  tmux_minor="${tmux_numbers#* }"
  if [ "${tmux_major}" -lt 3 ] || { [ "${tmux_major}" -eq 3 ] && [ "${tmux_minor}" -lt 2 ]; }; then
    echo "❌ ${tmux_label} is too old: ${BINARY} needs tmux 3.2 or newer, and 3.7 or newer is best." >&2
    if [ "${installed_now}" = 1 ]; then
      echo "   This is your distribution's tmux package (the one just installed), and it is too old for this release of your system." >&2
    fi
    echo "   Install a newer tmux (a newer release of your system, or one built from source), then run this installer again. (To go on without this check, set FY_INSTALL_SKIP_PREFLIGHT=1.)" >&2
    exit 1
  fi
  if [ "${tmux_major}" -eq 3 ] && [ "${tmux_minor}" -lt 7 ]; then
    echo "ℹ️  ${tmux_label} works. Before 3.7, tmux can lose every session at once if one is ended from outside ${BINARY}; 3.7 or newer removes that."
  fi
}

# Finds what is missing (curl, tmux), asks ONE question, installs it, checks again, and goes on. It never installs
# without a yes, and with no terminal and no FY_INSTALL_YES=1 it only prints the lines, as it always did.
preflight() {
  find_missing
  if [ -n "${missing_names}" ]; then
    no_admin=0
    if ! find_installer; then
      if [ "${no_admin}" = 1 ]; then
        say_missing "❌" 0 >&2
        say_ask_admin
        exit 1
      fi
      stop_with_lines
    fi
    # Nobody to ask: print the lines once, as they always were.
    if [ "${ASSUME_YES}" != "1" ] && ! open_terminal; then
      stop_with_lines
    fi
    say_missing "ℹ️ " 0
    wanted="${missing_names}"
    confirm "Install ${wanted} now?" || stop_with_lines 2
    # Ask sudo ONCE, on its own terminal, whether this account may use it at all: a refusal ends here, with no second
    # password question and nothing half installed. (With no terminal a failure means "no terminal", so it is not read.)
    if [ "${elevate}" = "sudo" ] && open_terminal; then
      echo '   $ sudo -v'
      if ! sudo -v </dev/null; then
        say_ask_admin
        exit 1
      fi
    fi
    install_failed=0
    install_missing || install_failed=1
    # Look again whatever the manager said: it can report an unrelated error and still have installed both.
    find_missing
    if [ -n "${missing_names}" ]; then
      if [ "${install_failed}" = 1 ]; then
        echo "❌ ${missing_names} was not installed." >&2
      else
        echo "❌ the install finished, but ${missing_names} still cannot be found." >&2
      fi
      # A package command failed for somebody who is not root: the sudo line would only be refused again.
      if [ "${install_failed}" = 1 ] && [ "${elevate}" = "sudo" ]; then
        want_pkgs
        say_ask_admin after
        exit 1
      fi
      stop_with_lines 2
    fi
    if [ "${install_failed}" = 1 ]; then
      echo "ℹ️  the package manager reported an error, but ${wanted} is here, so the install goes on."
    fi
    installed_now=1
    echo "✅ installed what was missing"
  fi
  check_tmux_release
  echo "✅ tmux is present"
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

# True only when the startup file $1 holds OUR exact line. Another person's PATH lines are never read: a second entry on
# PATH is harmless, a missing one is not.
rc_has_bin_dir() {
  [ -f "$1" ] || return 1
  grep -Fxq "export PATH=\"${BIN_DIR}:\$PATH\"" "$1" 2>/dev/null
}

# A BIN_DIR that is safe to write inside double quotes in a startup file: absolute, and none of  " $ ` \
bin_dir_is_plain() {
  case "${BIN_DIR}" in
  /*) ;;
  *) return 1 ;;
  esac
  case "${BIN_DIR}" in
  *'"'* | *'$'* | *'`'* | *\\*) return 1 ;;
  esac
  return 0
}

# The command a person runs themselves to put BIN_DIR on PATH, for the shell they have.
print_path_command() {
  if [ "${hint_fish}" = 1 ]; then
    echo "     fish_add_path \"${BIN_DIR}\""
  else
    echo "     echo 'export PATH=\"${BIN_DIR}:\$PATH\"' >> \$HOME/${hint_rc}"
  fi
}

# When BIN_DIR is not on PATH, say so and offer to add it (a `curl | sh` shell rarely has it, and a Mac never does by
# default). Asked the same way as the host tools: Enter is yes, FY_INSTALL_YES=1 is yes, and with no terminal the line is
# only printed. The rc file is only appended to when it does not already put BIN_DIR on PATH, so a second run adds nothing.
path_hint() {
  case ":${PATH}:" in
  *":${BIN_DIR}:"*) return 0 ;;
  esac
  hint_fish=0
  hint_rc=""
  case "${SHELL:-}" in
  */fish) hint_fish=1 ;;
  */zsh) hint_rc='.zshrc' ;;
  */bash)
    if [ "${os}" = "darwin" ]; then
      # bash reads the FIRST of these and no later one, so a new ~/.bash_profile would hide an existing ~/.profile.
      hint_rc='.bash_profile'
      for candidate in .bash_profile .bash_login .profile; do
        if [ -f "${HOME}/${candidate}" ]; then
          hint_rc="${candidate}"
          break
        fi
      done
    else
      hint_rc='.bashrc'
    fi
    ;;
  *) hint_rc='.profile' ;;
  esac
  if [ "${ASSUME_YES}" != "1" ] && ! open_terminal; then
    echo "📝 ${BIN_DIR} is not on your PATH. Run this once, then open a new terminal:"
    print_path_command
    return 0
  fi
  echo "📝 ${BIN_DIR} is not on your PATH."
  if ! bin_dir_is_plain; then
    echo "   It is not a plain absolute path, so it is not written into a startup file for you. Run this once, then open a new terminal:"
    print_path_command
    return 0
  fi
  if [ "${hint_fish}" = 1 ]; then
    if ! command -v fish >/dev/null 2>&1; then
      echo "   Run this in fish once, then open a new terminal:"
      print_path_command
      return 0
    fi
    if confirm "Add it with fish_add_path now?"; then
      if fish -c "fish_add_path \"${BIN_DIR}\"" </dev/null; then
        echo "✅ added ${BIN_DIR} to fish's PATH. Open a new terminal to use it."
        return 0
      fi
      echo "   fish_add_path failed. Run this once, then open a new terminal:"
    else
      echo "   Run this once, then open a new terminal:"
    fi
    print_path_command
    return 0
  fi
  if rc_has_bin_dir "${HOME}/${hint_rc}"; then
    echo "ℹ️  ~/${hint_rc} already puts it on your PATH. Open a new terminal to use it."
    return 0
  fi
  if confirm "Add it to ~/${hint_rc} now?"; then
    # shellcheck disable=SC2016 # the $PATH written to the file must stay literal
    # A file that does not end in a newline would take our line onto its last one, so end that line first.
    if {
      if [ -s "${HOME}/${hint_rc}" ] && [ -n "$(tail -c 1 "${HOME}/${hint_rc}")" ]; then echo >>"${HOME}/${hint_rc}"; fi
      printf 'export PATH="%s:$PATH"\n' "${BIN_DIR}" >>"${HOME}/${hint_rc}"
    } 2>/dev/null; then
      echo "✅ added the line to ~/${hint_rc}. Open a new terminal to use it."
      return 0
    fi
    echo "   ~/${hint_rc} could not be written. Run this once, then open a new terminal:"
  else
    echo "   Run this once, then open a new terminal:"
  fi
  print_path_command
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

# ---- a home of an older Ferretry ----------------------------------------------------------------------------

# The one question the Ferretry 5 kernel asks of a home (decideHome, packages/core/kernel/contract/home.ts), asked here in sh BEFORE
# anything is copied: is the folder there, with something in it, and no home.json, and not merely what a killed first boot left (the
# folders config state state/kernel run logs, the lock run/daemon.lock, a home.json.*.tmp)? A test runs this and decideHome over the same
# made-up homes (scripts/release/tests/install.test.ts), so the two cannot drift. Returns 0 when it IS such a folder.
older_home_present() {
  oh_home="$1"
  [ -e "${oh_home}" ] || [ -L "${oh_home}" ] || return 1
  [ -f "${oh_home}/home.json" ] && return 1
  [ -d "${oh_home}" ] || return 0
  oh_entries="$(cd "${oh_home}" && find . ! -name . 2>/dev/null)" || return 0
  [ -n "${oh_entries}" ] || return 1
  oh_count=0
  while IFS= read -r oh_path; do
    oh_path="${oh_path#./}"
    oh_count=$((oh_count + 1))
    [ "${oh_count}" -le 200 ] || return 0
    [ -L "${oh_home}/${oh_path}" ] && return 0
    if [ -d "${oh_home}/${oh_path}" ]; then
      case "${oh_path}" in
      config | state | state/kernel | run | logs) ;;
      *) return 0 ;;
      esac
    elif [ -f "${oh_home}/${oh_path}" ]; then
      oh_size="$(wc -c <"${oh_home}/${oh_path}" | tr -d ' ')"
      case "${oh_path}" in
      run/daemon.lock) [ "${oh_size}" -le 65536 ] || return 0 ;;
      home.json.*.tmp)
        case "${oh_path}" in */*) return 0 ;; esac
        # The kernel's HOME_JSON_TEMP: home.json.<one or more of A-Za-z0-9_->.tmp, nothing else between.
        oh_mid="${oh_path#home.json.}"
        oh_mid="${oh_mid%.tmp}"
        [ -n "${oh_mid}" ] || return 0
        case "${oh_mid}" in *[!A-Za-z0-9_-]*) return 0 ;; esac
        [ "${oh_size}" -le 4096 ] || return 0
        ;;
      *) return 0 ;;
      esac
    else
      return 0
    fi
  done <<OH_EOF
${oh_entries}
OH_EOF
  return 1
}

# Says so and stops, with NOTHING installed or changed. The words are the kernel's OLDER_HOME_REMEDY, kept equal by the same test.
refuse_older_home() {
  oh_extra="${2:-}"
  echo "❌ ${1} is not empty and has no home.json, so Ferretry will not use or change it." >&2
  echo "   Ferretry 5 does not read an older Ferretry's home. If it is Ferretry 4's, do this in this order: first \`fy daemon uninstall\` (a stop alone lets its service come back at the next login), then restart the computer (that ends its ferrets), then move this folder aside or delete it, then run this install line again, and Ferretry starts empty. Or point FY_HOME at another folder." >&2
  if [ -n "${oh_extra}" ]; then echo "   ${oh_extra}" >&2; fi
  echo "   Nothing of Ferretry was installed or changed." >&2
  echo "   To move to Ferretry 5 on purpose: https://github.com/kirinnee/ferretry/blob/main/docs/migration/v4-to-v5-prompt.md" >&2
  exit 1
}

# Looks at the home this install would use (FY_HOME, else ~/.ferretry) and, when the fy already in BIN_DIR says 4.x, ALSO at ~/.ferretry:
# that fy and its daemon are version 4's, and replacing them kills version 4 at its next restart whichever folder this install was told
# to use. A person who moved ~/.ferretry aside (the 4-to-5 page) gets through although fy is still a 4.x. Stops with the sentence.
refuse_if_older_home() {
  rh_default="${HOME}/.ferretry"
  if older_home_present "${fy_home}"; then refuse_older_home "${fy_home}"; fi
  # An fy that is there and does not clearly say 5 or newer (it cannot run, or says nothing) is treated as version 4: only a clear 5+ skips.
  if [ "${fy_home}" != "${rh_default}" ] && { [ -e "${BIN_DIR}/${BINARY}" ] || [ -L "${BIN_DIR}/${BINARY}" ]; }; then
    rh_have="$("${BIN_DIR}/${BINARY}" --version 2>/dev/null | grep -Eo '[0-9]+[.][0-9]+[.][0-9]+' | head -n 1 || true)"
    case "${rh_have}" in
    [5-9].* | [1-9][0-9].*) ;;
    *)
      if older_home_present "${rh_default}"; then
        refuse_older_home "${rh_default}" "This would replace Ferretry 4's own programs in ${BIN_DIR}; set BIN_DIR to another folder to have both."
      fi
      ;;
    esac
  fi
}

# ---- the install ------------------------------------------------------------------------------------------

# Whether every program of the unpacked archive ($1) is in BIN_DIR already, byte for byte. A doubt is a no.
same_programs() {
  command -v cmp >/dev/null 2>&1 || return 1
  same_count=0
  for artifact in "$1"/*; do
    if [ -f "${artifact}" ] && [ -x "${artifact}" ]; then
      cmp -s "${artifact}" "${BIN_DIR}/$(basename "${artifact}")" || return 1
      same_count=$((same_count + 1))
    fi
  done
  [ "${same_count}" -ge 2 ]
}

# Whether the user service runs the daemon file $1 as it stands on disk now, starts by itself after the next login, and the daemon
# answers. Linux only: a process whose file was replaced after it started reads "(deleted)" there. Anywhere else, and on any doubt, no:
# the service is then installed again.
service_runs() {
  systemctl --user is-enabled --quiet "${DAEMON}" >/dev/null 2>&1 </dev/null || return 1
  service_pid="$(systemctl --user show -p MainPID --value "${DAEMON}" 2>/dev/null </dev/null || true)"
  case "${service_pid}" in '' | 0 | *[!0-9]*) return 1 ;; esac
  [ "$(readlink "/proc/${service_pid}/exe" 2>/dev/null || true)" = "$1" ] || return 1
  "${BIN_DIR}/${BINARY}" daemon status </dev/null >/dev/null 2>&1
}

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
  # FY_INSTALL_YES=1 answers every question yes, for a run with nobody at the keyboard. With neither it nor a terminal,
  # nothing is installed or edited and the lines are only printed.
  ASSUME_YES="${FY_INSTALL_YES:-0}"
  tty_open=0
  no_admin=0
  installed_now=0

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
  elif ! command -v curl >/dev/null 2>&1; then
    # FY_INSTALL_SKIP_PREFLIGHT skips the tools a ferret needs. This one the installer needs itself.
    echo "❌ curl is missing. This installer downloads ${BINARY} with it." >&2
    echo "   Install curl:  $(package_line curl)" >&2
    exit 1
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
    echo "🧪 test build: the rolling 5.0 preview (${PREVIEW_TAG}), replaced when the app of a newer build goes live"
    echo "⚠️  unsigned: it is checked against its checksums only, carries no release signature and does not update itself."
    echo "    Run this installer again to take the newest build."
  fi

  # Ferretry 5 over a home of an older Ferretry: say so BEFORE anything is downloaded or copied. A named 5 or newer (a v5+ tag, the
  # preview) is known now; "latest" is known only once its archive is open (below), still before anything is copied.
  fy_home="${FY_HOME:-${HOME}/.ferretry}"
  case "${VERSION}" in
  "${PREVIEW_TAG}" | v[5-9]* | v[1-9][0-9]* | [5-9]* | [1-9][0-9]*)
    refuse_if_older_home
    ;;
  esac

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

  mkdir -p "${BIN_DIR}"
  contents="${tmp}/contents"
  mkdir -p "${contents}"
  tar -xzf "${tmp}/${archive}" -C "${contents}"

  # "latest" goes on without the look only when the archive's own fy CLEARLY says 4.x, before any file is copied. An answer that is
  # missing (an fy that cannot run: a temporary folder mounted noexec, no fy in the archive) or anything else looks at the home first.
  if [ "${VERSION}" = "latest" ]; then
    opened_version=""
    if [ -x "${contents}/${BINARY}" ]; then
      opened_version="$("${contents}/${BINARY}" --version 2>/dev/null | grep -Eo '[0-9]+[.][0-9]+[.][0-9]+' | head -n 1 || true)"
    fi
    case "${opened_version}" in
    4.*) ;;
    *) refuse_if_older_home ;;
    esac
  fi

  # The same build again, and its service already runs it: nothing is replaced and nobody's work is interrupted.
  if [ "${INSTALL_SERVICE}" = "1" ] && same_programs "${contents}" && service_runs "${BIN_DIR}/${DAEMON}"; then
    echo "✅ this build is already installed and running. Nothing was changed."
    if [ -n "${preview_commit}" ]; then
      echo "🧪 it is the 5.0 test build at commit ${preview_commit}"
    fi
    path_hint
    linger_hint
    git_hint
    echo "   To pair a browser:  ${BIN_DIR}/${BINARY} pair"
    echo "   Something not right? This sets the service up again:  PATH=\"${BIN_DIR}:\$PATH\" FY_DAEMON_BIN=\"${BIN_DIR}/${DAEMON}\" ${BIN_DIR}/${BINARY} daemon install"
    return 0
  fi

  echo "📦 installing to ${BIN_DIR} ..."
  # A cut-short `fy update` leaves its record (.update-transaction.json) and staged (.new) and backup (.previous) files in this
  # folder. A whole new set makes that plan void: left here, the next `fy update` would refuse for ever ("staged ... is gone") or
  # move an old staged file over the program installed below. Only the files of the programs installed here go; the folder's other
  # files are not touched.
  # The record goes FIRST: cut off between the two, a record without its backups would make the next `fy update` call a mixed set
  # restored; without the record, left-over files hurt nobody.
  rm -f "${BIN_DIR}/.update-transaction.json" "${BIN_DIR}/.update-transaction.json.tmp"
  for artifact in "${contents}"/*; do
    if [ -f "${artifact}" ] && [ -x "${artifact}" ]; then
      binary="$(basename "${artifact}")"
      rm -f "${BIN_DIR}/${binary}.new" "${BIN_DIR}/${binary}.previous"
    fi
  done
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
    git_hint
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
    echo "   Look at why with:  PATH=\"${BIN_DIR}:\$PATH\" FY_DAEMON_BIN=\"${daemon}\" ${cli} daemon install" >&2
    exit 1
  fi

  path_hint
  linger_hint
  git_hint

  if [ "${INSTALL_PAIR}" != "1" ]; then
    echo "ℹ️  skipped pairing (FY_INSTALL_PAIR=${INSTALL_PAIR}). Run  ${cli} pair  when you are ready."
    return 0
  fi

  # At a terminal, stay and report the scan; with no terminal, print the link and return.
  echo "📱 pairing a browser ..."
  if [ -t 1 ]; then
    pair_ok=0
    "${cli}" pair </dev/null || pair_ok=1
  else
    pair_ok=0
    "${cli}" pair --no-wait </dev/null || pair_ok=1
  fi
  if [ "${pair_ok}" -ne 0 ]; then
    # At a terminal the usual reason is a link nobody opened in time: the install worked, so it does not end as a failure. The daemon
    # is asked first, since it may be what went away.
    if ! "${cli}" daemon status </dev/null >/dev/null 2>&1; then
      echo "❌ nothing new was paired: the reason is above, and the daemon does not answer now." >&2
      echo "   Look at why with:  ${cli} daemon status" >&2
      exit 1
    fi
    if [ -t 1 ]; then
      echo "ℹ️  nothing new was paired: the reason is above. Ferretry itself is installed and running."
      echo "   For a new link, which works for 2 minutes:  ${cli} pair"
      return 0
    fi
    echo "❌ no pairing link could be made: the reason is above. Ferretry itself is installed and running." >&2
    echo "   Try again with:  ${cli} pair" >&2
    exit 1
  fi

  # This is a real build: the phone must pair first, and the app then asks for a passkey.
  echo "✅ Next: go on in the browser. Nothing open there yet? Open the link above."
}

main "$@"
