#!/usr/bin/env bash
# The first statements, so a download cut anywhere after them is noticed (`main` is called on the LAST line).
fy_update_started=0
trap '[ "${fy_update_started}" = 1 ] || { echo "❌ the download was cut short, so nothing was done. Run the line again." >&2; exit 1; }' EXIT
set -euo pipefail

# Update Ferretry 5 on Linux, whichever way it was installed, with a copy of its data first.
#
#   fy update                 (this file is compiled into fy, which gives it the stamp of its own build)
#   bash <(curl -fsSL --connect-timeout 30 --max-time 60 <this file at ONE fixed commit>)
#
# WHY IT CHOOSES: the installer's line on a Nix install puts a second Ferretry into ~/.local/bin and gives it the service, and the
# Nix line refuses from then on. A person should not have to know which line is theirs.
#
# WHAT HOLDS, whatever fails (scripts/release/tests/update.test.ts):
#   - `fy` in /nix/store: `nix-update.sh` at one fixed commit does everything. `fy` in ~/.local/bin: the preview's installer, after a
#     copy. Any other `fy`, no `fy`, or one that is not version 5: nothing is touched. It never goes from one way to the other.
#   - Everything is downloaded, and the programs are checked, before anything stops; the installer then reads the files that are here.
#     The version that is here already is said to be the newest one, and nothing stops. `fy` never gets an older one than itself:
#     an older program may not know what a newer one has stored.
#   - No copy, no update; a copy gets its real name only when it is complete.
#   - The programs from before stand beside the copy until the new ones run. An installer that broke off half way gets them put back;
#     when all the new ones are in and do not run, the last line says where the old ones are.
#   - Ferretry that was stopped by this script is started again, also after Ctrl-C, and the last line says what is true.
#     One that was off before runs too: an update always ends with Ferretry on. When it does not start, that line says why.
#   - It deletes nothing of yours.
#
# Functions, against the shell rules' default: `main` keeps a cut download from running, and `finish` is the one way out after
# Ferretry was stopped. The copy is made as `nix-update.sh` makes it; that file is run from a fixed commit, so nothing is shared.

NIX_UPDATE="https://raw.githubusercontent.com/kirinnee/ferretry/22c29ee1b468abb489e6aebc65cff9f6ef3c4f37/scripts/release/nix-update.sh"

fail() {
  echo "❌ $1" >&2
  exit 1
}

# A computer set up with the wget line has curl too (the installer brings it), but one where it was taken away again has not.
download() {
  if command -v curl >/dev/null; then
    curl -fsSL --connect-timeout 30 --max-time 600 -o "$2" "$1" || return 1
  elif command -v wget >/dev/null; then
    wget -nv -T 30 -O "$2" "$1" || return 1
  else
    fail "neither curl nor wget is here, so nothing can be downloaded"
  fi
  [ -s "$2" ]
}

main() {
  fy_update_started=1
  stopped=no
  off=no
  said="Nothing was changed."
  scratch="$(mktemp -d)"
  work=""
  keep=""
  back=no
  trap finish EXIT
  trap 'exit 130' INT
  trap 'exit 129' HUP
  trap 'exit 143' TERM

  [ "$(uname -s)" = Linux ] || fail "this line is for Linux"
  # At the END: a terminal that was open before the first install does not know the folder yet, and any other fy goes first.
  PATH="${PATH}:${HOME}/.local/bin"
  # The program file itself: an alias or a function called fy says nothing about how it was installed.
  fy="$(type -P fy || true)"
  [ -n "${fy}" ] || fail "there is no Ferretry on this computer"
  version="$("${fy}" --version 2>/dev/null | head -n 1 || true)"
  case "${version}" in 5.*) ;; *) fail "this line is for Ferretry 5, and ${fy} is ${version:-not a Ferretry that answers}" ;; esac
  [ -z "${FY_DAEMON_BIN:-}" ] || fail "FY_DAEMON_BIN names another program: run unset FY_DAEMON_BIN, then this line again"

  case "$(readlink -f "${fy}")" in
  /nix/store/*) by_nix "${1:-}" ;;
  "$(readlink -m "${HOME}/.local/bin")/fy") by_installer ;;
  *) fail "I do not know how this Ferretry was installed: it is ${fy}. Update it the way you installed it" ;;
  esac
}

by_nix() {
  echo "📝 This Ferretry was installed by Nix."
  if ! download "${NIX_UPDATE}" "${scratch}/nix-update.sh" || ! bash -n "${scratch}/nix-update.sh"; then
    fail "the Nix update could not be downloaded"
  fi
  # It has its own last line, so `finish` says nothing after it.
  trap - EXIT
  status=0
  bash "${scratch}/nix-update.sh" update "$1" || status=$?
  rm -rf "${scratch}"
  exit "${status}"
}

by_installer() {
  home="${FY_HOME:-${HOME}/.ferretry}"
  case "${home}" in /*) ;; *) fail "FY_HOME must be a full path, not ${home}" ;; esac
  [ -f "${home}/home.json" ] || fail "${home} is not a Ferretry 5 folder"
  # The folder itself, also when its name is a link: a copy of the link would be no copy. The installer gets the name as it was
  # given: its service names that one, and it refuses another.
  named="${home%/}"
  home="$(cd "${home}" && pwd -P)"
  # A shell of su, sudo or cron has no way to the person's services: every start would fail there, after the stop.
  if [ -e "${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user/fyd.service" ] && ! systemctl --user show-environment >/dev/null 2>&1; then
    fail "this shell cannot reach the service Ferretry runs in (a shell of su, sudo or cron cannot): log in as yourself, for example over SSH, then run this line again"
  fi
  # The programs in ~/.local/bin are not the ones that run: a second Ferretry, from Nix, has the service.
  if service_programs | grep -Eq '/nix/store/|/\.nix-profile/|/nix/profile/'; then
    fail "there are two Ferretrys here: ${fy}, and one from Nix, which is the one that runs. Run export PATH=\"\$HOME/.nix-profile/bin:\$PATH\", then this line again"
  fi
  # The installer needs both, also for files that are here: it would ask for them, and for a password, after the stop.
  for tool in curl tmux; do
    command -v "${tool}" >/dev/null || fail "${tool} is not installed. Install it (on Ubuntu and Debian: sudo apt install ${tool}), then run this line again"
  done
  # The same lock as nix-update.sh. The daemon that is started below never keeps it (9<&-).
  exec 9<"${home}/home.json"
  flock -n 9 || fail "an update runs already"

  copy="${home}-before-$(date +%Y%m%d-%H%M%S)"
  bin="$(dirname "$(readlink -f "${fy}")")"
  echo "📝 This Ferretry was installed with the install line."
  echo "📝 1. It downloads the newest version while Ferretry goes on running."
  echo "📝 2. It stops Ferretry for a moment and copies ${home} to ${copy}."
  echo "📝 3. It installs the new version and starts Ferretry again. Your ferrets go on running."
  echo "📝 4. It deletes nothing of yours."
  need_space
  get_names
  if is_older; then
    start_if_off
    said="There is no newer version than the one you have. Nothing was changed"
    return 0
  fi
  if is_newest && service_runs; then
    said="You already have the newest version. Nothing was changed"
    return 0
  fi
  get_programs
  if same_programs && service_runs; then
    said="You already have the newest version. Nothing was changed"
    return 0
  fi
  if same_programs && is_off; then
    start_if_off
    said="You already have the newest version. Nothing was changed"
    return 0
  fi

  stop_ferretry
  echo "📦 Copying your data"
  said="Your data was not changed. An unfinished copy is at ${copy}.part: you may delete it"
  copy_folder "${copy}.part"
  still_stopped
  mv -T "${copy}.part" "${copy}"
  keep_programs
  said="The installer did not finish. Your data is not lost: a copy of it from before is at ${copy}. Run this line again"
  # Every switch is named, whatever this terminal has set. No pairing: a browser that was paired stays paired.
  VERSION=v5-preview CHANNEL=preview FY_INSTALL_RELEASES_URL="file://${work}" TMPDIR="${work}" BIN_DIR="${bin}" FY_HOME="${named}" \
    FY_INSTALL_SERVICE=1 FY_INSTALL_PAIR=0 bash "${files}/install.sh" 9<&-
  said="Ferretry is updated. The copy from before is at ${copy}. Now press Reload in the app"
}

# The release has only the newest programs, so these are the last ones of the build that runs here. They get their name when all are there.
keep_programs() {
  mkdir -m 700 "${work}/before"
  for program in "${work}/programs"/*; do
    program="$(basename "${program}")"
    [ ! -f "${bin}/${program}" ] || cp -p "${bin}/${program}" "${work}/before/${program}" || fail "the copy of the programs failed"
  done
  sync -f "${work}/before"
  mv -T "${work}/before" "${copy}.programs"
  keep="${copy}.programs"
}

# Each one whole beside its place first: a ferret can be running the file that is replaced. The daemon of a new set starts last, so
# a set that is not whole never touched the data.
put_programs_back() {
  for program in "${keep}"/*; do
    program="$(basename "${program}")"
    cp -p "${keep}/${program}" "${bin}/.${program}.back" && mv -f "${bin}/.${program}.back" "${bin}/${program}" || return 1
  done
}

# Which build is the newest one, checked. Everything is put beside the folder and not in /tmp: that can be memory, and the whole
# release is about 250 MB.
get_names() {
  releases="${FY_INSTALL_RELEASES_URL:-https://github.com/kirinnee/ferretry/releases}/download/v5-preview"
  work="$(mktemp -d "$(dirname "${home}")/.ferretry-update-XXXXXX")"
  files="${work}/download/v5-preview"
  mkdir -p "${files}" "${work}/programs"
  case "$(uname -m)" in x86_64 | amd64) arch=amd64 ;; aarch64 | arm64) arch=arm64 ;; *) fail "there is no Ferretry for $(uname -m)" ;; esac
  archive="fy_linux_${arch}.tar.gz"
  echo "⬇️  Downloading"
  get_checked checksums.txt preview.txt
  newest="$(awk -F= '$1 == "stamp" { print $2 }' "${files}/preview.txt" | grep -E '^[1-9][0-9]{0,11}$' || true)"
}

# `fy` names the build it is; a person's line cannot, and compares the programs themselves.
is_older() {
  [ -n "${FY_UPDATE_STAMP:-}" ] && [ "${newest:-0}" -lt "${FY_UPDATE_STAMP}" ]
}

is_newest() {
  [ -n "${FY_UPDATE_STAMP:-}" ] && [ "${newest}" = "${FY_UPDATE_STAMP}" ]
}

get_programs() {
  # The installer is run, so it is checked like the programs.
  get_checked install.sh "${archive}"
  bash -n "${files}/install.sh" || fail "the installer could not be downloaded"
  tar -xzf "${files}/${archive}" -C "${work}/programs"
}

# A build that goes live at this very moment replaces the files one after the other: then a file is not the one of its checksum.
get_checked() {
  for file in "$@"; do
    download "${releases}/${file}" "${files}/${file}" || fail "${file} could not be downloaded"
    [ "${file}" != checksums.txt ] || continue
    if ! (cd "${files}" && grep " ${file}\$" checksums.txt | sha256sum -c --status -); then
      fail "${file} is not the one of its checksum. A newer version may be coming in just now: wait two minutes, then try again"
    fi
  done
}

# Only the programs: the archive holds a licence and the like too, and the installer leaves those out.
same_programs() {
  [ -x "${work}/programs/fyd" ] || return 1
  for program in "${work}/programs"/*; do
    if [ ! -f "${program}" ] || [ ! -x "${program}" ]; then continue; fi
    cmp -s "${program}" "${bin}/$(basename "${program}")" || return 1
  done
}

# The service runs the program that is on the disk now, not one that was replaced under it by a run that was cut off.
service_runs() {
  pid="$(systemctl --user show -p MainPID --value fyd 2>/dev/null || true)"
  [ -n "${pid}" ] && [ "$(readlink "/proc/${pid}/exe" 2>/dev/null || true)" = "${bin}/fyd" ] && is_running
}

# What the service would start, and what it runs now.
service_programs() {
  systemctl --user show -p ExecStart --value fyd 2>/dev/null || true
  pid="$(systemctl --user show -p MainPID --value fyd 2>/dev/null || true)"
  readlink "/proc/${pid:-0}/exe" 2>/dev/null || true
}

is_running() {
  "${fy}" daemon status >/dev/null 2>&1
}

is_off() {
  ! is_running && [ ! -e "${home}/run/daemon.json" ] && ! is_starting
}

# Nothing to update, but it does not run: `finish` starts it.
start_if_off() {
  is_running || stopped=yes
  if is_off; then off=yes; fi
}

# A daemon of this folder that lives, also one that is only starting and says so nowhere yet; as in nix-update.sh. A daemon's
# helpers run the same program with a word of their own and are left out by it; a word that is not known here counts as a daemon.
is_starting() {
  while IFS= read -r link; do
    words=()
    mapfile -d '' -t words 2>/dev/null <"${link%/exe}/cmdline" || true
    case "${words[1]:-}" in tails | work | --plugin-child | --check | --print-config | --version | -v | --help | -h) continue ;; esac
    theirs="" their_user=""
    while IFS= read -r -d '' pair; do
      case "${pair}" in FY_HOME=*) theirs="${pair#FY_HOME=}" ;; HOME=*) their_user="${pair#HOME=}" ;; esac
    done 2>/dev/null <"${link%/exe}/environ" || true
    [ "$(readlink -m "${theirs:-${their_user}/.ferretry}")" != "${home}" ] || return 0
  done < <(find /proc/[0-9]*/exe -lname '*/fyd' 2>/dev/null || true)
  return 1
}

# It answers, and its service owns it: a bare one that somebody's fy command started ends with nobody to start it again.
runs_well() {
  answer="$("${fy}" daemon status 2>/dev/null)" && ! grep -q OUTSIDE <<<"${answer}"
}

# A stop that is refused leaves Ferretry running, and that is what is said.
stop_ferretry() {
  if ! is_running && [ ! -e "${home}/run/daemon.json" ]; then off=yes; fi
  stopped=yes
  if ! "${fy}" daemon stop; then
    if is_running; then stopped=no; fi
    fail "Ferretry could not be stopped"
  fi
  touch "${scratch}/stopped"
}

# Any fy command in another terminal starts the daemon, and it would write into the folder while it is copied. `run/` changes at
# every start; one that starts this very moment writes there a little later, so the look waits for it.
still_stopped() {
  sleep 3
  if is_running || is_starting || [ -n "$(find "${home}/run" \( -newer "${scratch}/stopped" -o -newercm "${scratch}/stopped" \) 2>/dev/null)" ]; then
    fail "Ferretry was started meanwhile (any fy command in another terminal does that). Close it, then run this line again"
  fi
}

# Room for the copy and as much again left over (a full disk would stop Ferretry itself), and 3 GB for the new version on its way
# and the programs from before.
need_space() {
  needed="$({ du -sk "${home}" 2>/dev/null || true; } | awk '{ print $1 * 2 + 3145728 }')"
  free="$(df -Pk "$(dirname "${home}")" | awk 'NR == 2 { print $4 }')"
  [ "${free}" -gt "${needed}" ] || fail "not enough free disk space: $((needed / 1024)) MB needed, $((free / 1024)) MB free"
}

# tar and not cp: ferrets go on writing, and a file that changes or disappears under tar is its exit 1, while everything that
# makes a bad copy (a full disk above all) is 2.
copy_folder() {
  mkdir -m 700 "$1"
  set +e
  tar -C "${home}" --warning=no-file-changed --warning=no-file-removed --warning=no-file-ignored -cf - . | tar -C "$1" -xpf -
  parts=("${PIPESTATUS[@]}")
  set -e
  if [ "${parts[0]}" -gt 1 ] || [ "${parts[1]}" != 0 ]; then fail "the copy failed"; fi
  cmp -s "${home}/home.json" "$1/home.json" || fail "the copy failed"
  sync -f "$1"
}

# Start it, and keep what it said: the last line of a start that failed is the reason a person reads. Into a file and not a pipe: a
# daemon that keeps the pipe would hold this script.
start_ferretry() {
  "${fy}" daemon restart >"${scratch}/start" 2>&1 9<&- && result=0 || result=1
  cat "${scratch}/start"
  return "${result}"
}

why_not() {
  { sed -e 's/\x1b\[[0-9;]*m//g' -e 's/^[^[:alnum:]~/]*//' "${scratch}/start" 2>/dev/null || true; } | awk 'NF { last = $0 } END { print substr(last, 1, 400) }'
}

# The one way out. Ferretry runs, also when it was off before, and only then is said how it ended.
finish() {
  status=$?
  verdict="✅"
  [ "${status}" = 0 ] || verdict="❌ NOT done."
  # Nothing may end this part: a second Ctrl-C here would leave Ferretry stopped.
  trap '' INT HUP TERM
  trap - EXIT
  set +e
  if [ -n "${keep}" ] && [ "${status}" != 0 ] && ! same_programs; then
    if put_programs_back; then
      back=yes
      said="The installer did not finish, so the programs from before are back. Your data was not changed, and a copy of it is at ${copy}. Run this line again"
    fi
  fi
  # After anything but a good end it is started again without a look first: a stop that Ctrl-C cut off goes on by itself, so a
  # Ferretry that still answers now can be off a second later.
  if [ "${stopped}" = yes ] && { [ "${status}" != 0 ] || ! runs_well; }; then
    for pause in 5 15 40; do
      start_ferretry && break
      echo "📝 Ferretry does not run as it should yet, looking again in ${pause} seconds"
      sleep "${pause}"
      runs_well && break
    done
    if ! runs_well; then
      status=1
      verdict="${verdict/✅/❌}"
      reason="$(why_not)"
      said="${said%.}. But Ferretry does not run as it should yet${reason:+: ${reason%.}}. Wait a minute and run fy daemon status. If it is off or outside its service, run fy daemon restart"
    fi
  fi
  if [ -n "${keep}" ]; then
    if [ "${status}" = 0 ] || [ "${back}" = yes ]; then rm -rf "${keep}"; else said="${said%.}. The programs from before are at ${keep}. How to go back: https://github.com/kirinnee/ferretry/blob/rebuild/preview/docs/updating.md#going-back-to-an-older-build"; fi
  fi
  if [ "${off}" = yes ] && runs_well; then said="${said%.}. Ferretry was off before and runs now"; fi
  rm -rf "${scratch}" ${work:+"${work}"}
  echo
  if [ "${status}" = 0 ]; then echo "${verdict} ${said%.}."; else echo "${verdict} ${said%.}." >&2; fi
  exit "${status}"
}

main "$@"
