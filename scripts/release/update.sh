#!/usr/bin/env bash
# The first statements, so a download cut anywhere after them is noticed (`main` is called on the LAST line).
fy_update_started=0
trap '[ "${fy_update_started}" = 1 ] || { echo "❌ the download was cut short, so nothing was done. Run the line again." >&2; exit 1; }' EXIT
set -euo pipefail

# Update Ferretry 5 on Linux, whichever way it was installed, with a copy of its data first, and go back to that copy.
#
#   fy update                 (this file is compiled into fy, which gives it the stamp of its own build)
#   bash <(curl -fsSL --connect-timeout 30 --max-time 60 <this file at ONE fixed commit>)
#   bash <(curl … the same …) back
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
#   - The programs from before stand beside the copy, those of the last update only: a copy alone is no way back, for an older build
#     refuses what a newer one stored. An installer that broke off half way gets them put back. Programs that never ran well (a second
#     run after a bad one) do not take the place of the ones that did.
#   - `back` moves the newer folder aside and deletes nothing. The data goes back before the programs, so no older program ever runs
#     on newer data, and only once no ferret writes into the folder any more.
#   - Ferretry that was stopped by this script is started again, also after Ctrl-C, and the last line says what is true.
#     One that was off before runs too: an update always ends with Ferretry on. When it does not start, that line says why.
#   - It deletes nothing of yours.
#
# Functions, against the shell rules' default: `main` keeps a cut download from running, and `finish` is the one way out after
# Ferretry was stopped. The copy is made, and the ferrets are ended, as `nix-update.sh` does it; that file is run from a fixed commit,
# so nothing is shared.

NIX_UPDATE="https://raw.githubusercontent.com/kirinnee/ferretry/48625ddcf08c8fe1b5e786b1122fb51a9f048baf/scripts/release/nix-update.sh"

how_back="https://github.com/kirinnee/ferretry/blob/rebuild/preview/docs/updating.md#going-back-to-an-older-build"

fail() {
  echo "❌ $1" >&2
  exit 1
}

# A computer set up with the wget line has curl too (the installer brings it), but one where it was taken away again has not.
# 22 (wget: 8) is a server that answers without the file; anything else is a line that broke.
download() {
  got=0
  if command -v curl >/dev/null; then
    curl -fsSL --connect-timeout 30 --max-time 600 -o "$2" "$1" || got=$?
  elif command -v wget >/dev/null; then
    wget -nv -T 30 -O "$2" "$1" || got=$?
    [ "${got}" != 8 ] || got=22
  else
    fail "neither curl nor wget is here, so nothing can be downloaded"
  fi
  [ "${got}" = 0 ] || return "${got}"
  [ -s "$2" ]
}

main() {
  fy_update_started=1
  mode=update
  if [ "${1:-}" = back ]; then
    mode=back
    shift
  fi
  stopped=no
  off=no
  said="Nothing was changed."
  scratch="$(mktemp -d)"
  work=""
  keep=""
  back=no
  staged=""
  meanwhile="Ferretry was started meanwhile (any fy command in another terminal does that). Close it, then run this line again"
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
  bash "${scratch}/nix-update.sh" "${mode}" "$1" || status=$?
  rm -rf "${scratch}"
  exit "${status}"
}

by_installer() {
  home="${FY_HOME:-${HOME}/.ferretry}"
  case "${home}" in /*) ;; *) fail "FY_HOME must be a full path, not ${home}" ;; esac
  # A run of `back` that was cut off between its two renames leaves no folder at all, and the newest data beside it.
  if [ ! -e "${home}" ]; then
    real="$(readlink -m "${home}")"
    moved="$(find "$(dirname "${real}")" -maxdepth 1 -type d -name "$(basename "${real}")-newer-*" 2>/dev/null | sort | tail -n 1 || true)"
    [ -z "${moved}" ] || fail "${real} is missing: going back was cut off. Your data is safe at ${moved}. Run mv -T ${moved@Q} ${real@Q}, then this line again"
  fi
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
  # The same lock as nix-update.sh. The daemon that is started below never keeps it (9<&-).
  exec 9<"${home}/home.json"
  flock -n 9 || fail "an update runs already"

  stamp="$(date +%Y%m%d-%H%M%S)"
  bin="$(dirname "$(readlink -f "${fy}")")"
  take_kept_programs
  if [ "${mode}" = back ]; then go_back; else update_programs; fi
}

# The programs from before an update that an older updater made: it deletes its own, and the installer it ran kept them under this name.
take_kept_programs() {
  for kept in "${home}"-before-*.programs.kept; do
    if [ -L "${kept}" ] || [ ! -d "${kept}" ] || [ ! -O "${kept}" ]; then continue; fi
    if [ -e "${kept%.kept}" ]; then rm -rf --one-file-system "${kept}"; else mv -T "${kept}" "${kept%.kept}"; fi
  done
}

update_programs() {
  # The installer needs curl, also for files that are here: it would ask for it, and for a password, after the stop. tmux is NOT asked for:
  # without it no ferret runs here, so there is nothing to end, and an update must not need what only ferrets need.
  command -v curl >/dev/null || fail "curl is not installed. Install it (on Ubuntu and Debian: sudo apt install curl), then run this line again"
  copy="${home}-before-${stamp}"
  echo "📝 This Ferretry was installed with the install line."
  echo "📝 1. It downloads the newest version while Ferretry goes on running."
  echo "📝 2. It stops Ferretry for a moment and copies ${home} to ${copy}."
  echo "📝 3. It installs the new version and starts Ferretry again. Your ferrets go on running."
  echo "📝 4. It deletes nothing of yours, and keeps the version from before beside the copy. To go back later: ${how_back}"
  say_large "${home}"
  start_if_off
  need_space "${home}"
  get_names
  if is_older; then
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
    said="You already have the newest version. Nothing was changed"
    return 0
  fi

  ran=no
  if service_runs; then ran=yes; fi
  stop_ferretry
  echo "📦 Copying your data"
  said="Your data was not changed. An unfinished copy is at ${copy}.part: you may delete it"
  copy_folder "${home}" "${copy}.part" leave-out
  still_stopped
  mv -T "${copy}.part" "${copy}"
  keep_programs
  said="The installer did not finish. Your data is not lost: a copy of it from before is at ${copy}. Run this line again"
  # Every switch is named, whatever this terminal has set. No pairing: a browser that was paired stays paired.
  VERSION=v5-preview CHANNEL=preview FY_INSTALL_RELEASES_URL="file://${work}" TMPDIR="${work}" BIN_DIR="${bin}" FY_HOME="${named}" \
    FY_UPDATE_KEEPS_PROGRAMS=1 FY_INSTALL_SERVICE=1 FY_INSTALL_PAIR=0 FY_INSTALL_YES=0 bash "${files}/install.sh" 9<&-
  said="Ferretry is updated. The copy from before is at ${copy}. Now press Reload in the app"
}

# The release has only the newest programs, so these are the last ones of the build that runs here. They get their name when all are there.
# The new ones once more, or the ones of an update that did not end well and that do not run either, are no version to go back to: they
# are kept only until the installer is done, and the pair of the run before stays the way back. `.open` says that an update did not end.
keep_programs() {
  mkdir -m 700 "${work}/before"
  for program in "${work}/programs"/*; do
    program="$(basename "${program}")"
    [ ! -f "${bin}/${program}" ] || cp -p "${bin}/${program}" "${work}/before/${program}" || fail "the copy of the programs failed"
  done
  sync -f "${work}/before"
  keep="${work}/before"
  if same_programs || { [ "${ran}" = no ] && did_not_end; }; then return 0; fi
  : >"${copy}.programs.open"
  mv -T "${work}/before" "${copy}.programs"
  keep="${copy}.programs"
}

did_not_end() {
  for mark in "${home}"-before-*.programs.open; do
    if [ -d "${mark%.open}" ]; then return 0; fi
  done
  return 1
}

# Each one whole beside its place first: a ferret can be running the file that is replaced. The daemon of a new set starts last, so
# a set that is not whole never touched the data.
stage_programs() {
  staged="$1"
  for program in "$1"/*; do
    cp -p "${program}" "${bin}/.$(basename "${program}").back" || return 1
  done
  sync -f "${bin}"
}

# Only renames: nothing here needs room on the disk.
place_programs() {
  for program in "$1"/*; do
    program="$(basename "${program}")"
    mv -f "${bin}/.${program}.back" "${bin}/${program}" || return 1
  done
  staged=""
}

# The version of the last update is enough, and each is some hundred MB. Only folders with the exact name this script gives.
drop_older_programs() {
  for older in "${home}"-before-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9].programs; do
    if [ "${older}" = "$1" ] || [ -L "${older}" ] || [ ! -d "${older}" ] || [ ! -O "${older}" ]; then continue; fi
    rm -rf --one-file-system "${older}"
  done
}

# Every process of this folder's ferrets: the first one of each terminal, and whatever they started. Everything in a terminal
# of tmux carries TMUX=<socket>,… and keeps it when its terminal, or an earlier run of this line, is long gone.
ferret_processes() {
  { tmux -S "${socket}" list-panes -a -F '#{pane_pid}' 2>/dev/null || true; }
  { grep -lszF -e "TMUX=${socket}," -e "TMUX=${named}/state/terminals/tmux.sock," /proc/[0-9]*/environ 2>/dev/null || true; } | cut -d/ -f3
}

# End the ferrets of this folder and wait until they are gone: they outlive the daemon, and would go on writing by path into
# whatever stands at that place.
end_ferrets() {
  processes="$(ferret_processes)"
  tmux -S "${socket}" kill-server 2>/dev/null || true
  for ((tick = 0; tick < 100; tick++)); do
    alive=""
    for pid in ${processes}; do
      if kill -0 "${pid}" 2>/dev/null; then alive="${alive} ${pid}"; fi
    done
    [ -n "${alive}" ] || return 0
    sleep 0.2
  done
  names=""
  for pid in ${alive}; do names="${names} ${pid} ($(cat "/proc/${pid}/comm" 2>/dev/null || true))"; done
  fail "what your ferrets started did not end within 20 seconds:${names}. End it (kill${alive}), then run this line again"
}

# The newest copy that has its programs beside it. A person may delete either of the two.
find_copy() {
  copy=""
  while IFS= read -r programs; do
    if [ -f "${programs}/fy" ] && [ -f "${programs}/fyd" ] && [ -f "${programs%.programs}/home.json" ]; then copy="${programs%.programs}"; fi
  done < <(find "$(dirname "${home}")" -maxdepth 1 -type d -name "$(basename "${home}")-before-*.programs" | sort)
  programs="${copy}.programs"
}

go_back() {
  find_copy
  [ -n "${copy}" ] || fail "there is no copy with its version beside ${home}. An update keeps one; one made by an older Ferretry did not"
  before="$("${programs}/fy" --version 2>/dev/null | head -n 1 || true)"
  case "${before}" in 5.*) ;; *) fail "the version in ${programs} does not answer" ;; esac
  ! mountpoint -q "${home}" || fail "${home} is a disk of its own, so it cannot be moved aside"
  aside="${home}-newer-${stamp}"
  second="${home}-back-${stamp}"
  socket="${home}/state/terminals/tmux.sock"
  ferrets=0
  if [ -S "${socket}" ]; then
    command -v tmux >/dev/null || fail "tmux is not there, so the running ferrets could not be ended"
    # By its tty, and by TMUX for a shell that was started from one (screen, a pipe): this would wait for itself.
    own="this terminal is one of Ferretry's own and would be closed: run the line in a normal terminal or over SSH"
    case "${TMUX:-}" in "${socket},"* | "${named}/state/terminals/tmux.sock,"*) fail "${own}" ;; esac
    here="$(tty || true)"
    if { tmux -S "${socket}" list-panes -a -F '#{pane_tty}' 2>/dev/null || true; } | grep -xF "${here}" >/dev/null; then fail "${own}"; fi
    # A ferret's terminal is called fy-<id>; fy-webterm-<id> is a terminal opened in the app.
    ferrets="$({ tmux -S "${socket}" list-sessions -F '#{session_name}' 2>/dev/null || true; } | awk '/^fy-/ && !/^fy-webterm-/ { n++ } END { print n + 0 }')"
  fi

  echo "📝 This goes back to the version and the data of ${copy}."
  echo "📝 1. It ends the ferrets that run now (${ferrets}) and closes the terminals open in the app. Not all ferrets start again by themselves."
  echo "📝 2. What you did since that copy is not in Ferretry any more. It is kept in ${aside}."
  echo "📝 3. A login you renewed since then may ask you to sign in again."
  echo "📝 4. The app in your browser stays new. If it then asks for an update, it cannot use this older version: only fy in the terminal works until you update again."
  echo "📝 5. A browser or phone you removed since that copy can get in again, and one you paired since then must be paired again. When you are back, look with fy device ls and remove what should not be there with fy device revoke <id>."
  echo "📝 6. It deletes nothing."
  echo "📝 Press Enter to go back, or Ctrl-C to leave everything as it is."
  read -r _ || fail "nobody answered: run it in a terminal"
  need_space "${copy}" whole

  # Whole second ones of both first, so the folder is missing only between two renames and the copy itself stays.
  said="Nothing was changed. An unused second copy is at ${second}: you may delete it"
  copy_folder "${copy}" "${second}"
  stage_programs "${programs}" || fail "the copy of the programs failed"
  stop_ferretry
  said="Your data was not changed, but your ferrets were ended. An unused second copy is at ${second}: you may delete it"
  end_ferrets
  still_stopped
  # From here to the end nothing interrupts: the folder is missing between the two renames.
  trap '' INT HUP TERM
  # -T: a folder that appeared at the target is a failure, never a place to move into.
  mv -T "${home}" "${aside}"
  said="Your newer data is at ${aside}, the older data at ${second}: rename one of them to ${home}, then run fy daemon restart"
  mv -T "${second}" "${home}"
  take_large_over
  said="The older data is in place, but not the whole older version: run this line again. The copy ${copy} is untouched, and what you did since it is kept in ${aside}${large_note}"
  place_programs "${programs}" || fail "the programs could not be put back"
  sync -f "${home}" || true
  # One that began before the renames may show only now, and it can be the newer version on the older data. The copy was not touched,
  # so the next run starts from clean older data.
  said="The older version and the older data are in place, but another Ferretry was already using them. The copy ${copy} is untouched, and what you did since it is kept in ${aside}${large_note}"
  sleep 3
  if is_running || is_starting; then fail "${meanwhile}"; fi
  said="You are back. What you did since the copy is kept in ${aside}. Some ferrets may be stopped: fy ps shows them, fy resume <name> wakes one${large_note}"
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
  tries=1
  pause=20
  get_checked
}

# The number of the build that stands there now. It is read again with every download: a newer one can come in between.
read_newest() {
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
  ! is_older || fail "the version that is there now is older than the one you have"
  bash -n "${files}/install.sh" || fail "the installer could not be downloaded"
  tar -xzf "${files}/${archive}" -C "${work}/programs"
}

# A build that goes live at this very moment replaces the files one after the other: then a file is missing or not the one of its checksum. So
# the checksums and EVERY file are downloaded again, never one alone, and the whole update tries three times at most.
get_checked() {
  until all_there "$@" && all_match "$@"; do
    [ "${tries}" -lt 3 ] || fail "The new version is still being put up. Try again in a few minutes"
    tries=$((tries + 1))
    echo "📝 A newer version may be going up right now: ${wrong}. Downloading everything again in ${pause} seconds (${tries} of 3)"
    sleep "${pause}"
    pause=60
  done
  read_newest
}

all_there() {
  for file in checksums.txt preview.txt "$@"; do
    got=0
    download "${releases}/${file}" "${files}/${file}" || got=$?
    [ "${got}" != 0 ] || continue
    [ "${got}" = 22 ] || fail "${file} could not be downloaded"
    wrong="${file} is not there"
    return 1
  done
}

all_match() {
  for file in preview.txt "$@"; do
    (cd "${files}" && grep " ${file}\$" checksums.txt | sha256sum -c --status -) && continue
    wrong="${file} is not the one of its checksum"
    return 1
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

# An update ends with Ferretry on, whatever comes of it.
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
    fail "${meanwhile}"
  fi
}

# Large files a person sent and unfinished uploads never go into a copy, so an update needs no room and no time for them:
# state/ferrets/sessions/*/attachments/large and state/ferrets/sessions/*/uploads. The helpers below, up to `need_space`, are the
# same word for word in nix-update.sh and update.sh (each file is fetched alone, so they cannot share one).
plain_dir() {
  [ -d "$1" ] && [ ! -L "$1" ]
}

# The folders of folder $1 that stay out, one per line: "large" or "uploads". A link in the place of one, or of a folder above it, is
# none: it is not followed and not counted.
apart_folders() {
  local session
  plain_dir "$1/state" && plain_dir "$1/state/ferrets" && plain_dir "$1/state/ferrets/sessions" || return 0
  for session in "$1"/state/ferrets/sessions/*; do
    plain_dir "${session}" || continue
    if [ "$2" = large ]; then
      if plain_dir "${session}/attachments" && plain_dir "${session}/attachments/large"; then printf '%s\n' "${session}/attachments/large"; fi
    elif plain_dir "${session}/uploads"; then
      printf '%s\n' "${session}/uploads"
    fi
  done
  return 0
}

# The kB of folder $1 without them: all of it, less each of them by name (du's own --exclude would match across a slash).
size_without() {
  local total="" kind path
  total="$({ du -sk "$1" 2>/dev/null || true; } | awk 'END { print $1 + 0 }')"
  total="${total:-0}"
  for kind in large uploads; do
    while IFS= read -r path; do
      [ -n "${path}" ] || continue
      total=$((total - $({ du -sk "${path}" 2>/dev/null || true; } | awk 'END { print $1 + 0 }')))
    done < <(apart_folders "$1" "${kind}")
  done
  [ "${total}" -ge 0 ] || total=0
  printf '%s\n' "${total}"
}

# Said before the copy, and only when there are large files: how many and how big (a file that is not a regular one is not counted).
say_large() {
  local count=0 bytes=0 path size
  read -r count bytes <<<"$({
    while IFS= read -r path; do
      [ -n "${path}" ] || continue
      find "${path}" -type f -printf '%s\n' 2>/dev/null || true
    done < <(apart_folders "$1" large)
  } | awk '{ n++; b += $1 } END { print n + 0, b + 0 }')"
  [ "${count}" -gt 0 ] || return 0
  size="$(awk -v b="${bytes}" 'BEGIN { if (b >= 1e9) printf "%.1f GB", b / 1e9; else printf "%.1f MB", b / 1e6 }')"
  if [ "${count}" = 1 ]; then
    echo "📝 1 large file (${size}) is not in the copy. It stays in your Ferretry folder."
  else
    echo "📝 ${count} large files (${size}) are not in the copy. They stay in your Ferretry folder."
  fi
}

# How many files lie in folder $1, at least one: a folder nobody may read still holds something. A find that fails ends nothing.
count_files() {
  local n
  n="$({ find "$1" -type f 2>/dev/null || true; } | awk 'END { print NR }')"
  [ "${n}" -ge 1 ] || n=1
  printf '%s\n' "${n}"
}

# After the older data stands in place, and before anything starts: the large files go over to it by rename, also from the folder of an
# earlier way back that was cut off (every folder beside the home that is called -newer- and a date, the newest first). Only for a ferret the older data knows, never through
# a link, never over a name that is there (that one stays). A move that fails ends nothing: `large_note` then says where files still lie.
take_large_over() {
  local folders=() from session there one left
  large_note=""
  mapfile -t folders < <(find "$(dirname "${home}")" -maxdepth 1 -type d -name "$(basename "${home}")-newer-*" 2>/dev/null | sort -r || true)
  plain_dir "${home}/state" && plain_dir "${home}/state/ferrets" && plain_dir "${home}/state/ferrets/sessions" || return 0
  for from in "${folders[@]}"; do
    left=0
    if ! { plain_dir "${from}/state" && plain_dir "${from}/state/ferrets" && plain_dir "${from}/state/ferrets/sessions"; }; then continue; fi
    for session in "${from}"/state/ferrets/sessions/*; do
      there="${home}/state/ferrets/sessions/${session##*/}"
      if ! { plain_dir "${session}" && plain_dir "${session}/attachments" && plain_dir "${session}/attachments/large"; }; then continue; fi
      plain_dir "${there}" || continue
      if [ -L "${there}/attachments" ]; then continue; fi
      if [ ! -e "${there}/attachments" ]; then
        if ! mkdir -m 700 "${there}/attachments" 2>/dev/null; then
          left=$((left + $(count_files "${session}/attachments/large")))
          continue
        fi
      fi
      plain_dir "${there}/attachments" || continue
      if [ -L "${there}/attachments/large" ]; then continue; fi
      if [ ! -e "${there}/attachments/large" ]; then
        # Not there yet: the whole folder in one rename.
        mv -T "${session}/attachments/large" "${there}/attachments/large" 2>/dev/null ||
          left=$((left + $(count_files "${session}/attachments/large")))
        continue
      fi
      plain_dir "${there}/attachments/large" || continue
      for one in "${session}/attachments/large"/*; do
        plain_dir "${one}" || continue
        if [ -e "${there}/attachments/large/${one##*/}" ] || [ -L "${there}/attachments/large/${one##*/}" ]; then continue; fi
        mv -T "${one}" "${there}/attachments/large/${one##*/}" 2>/dev/null ||
          left=$((left + $(count_files "${one}")))
      done
    done
    if [ "${left}" -gt 0 ]; then
      if [ "${left}" = 1 ]; then
        large_note="${large_note}. 1 large file still lies in ${from}"
      else
        large_note="${large_note}. ${left} large files still lie in ${from}"
      fi
    fi
  done
  return 0
}

# Room for one more copy of $1 and as much again left over (a full disk would stop Ferretry itself), and 3 GB for the new version on its way
# and the programs from before.
need_space() {
  needed="$(if [ "${2:-}" = whole ]; then { du -sk "$1" 2>/dev/null || true; } | awk 'END { print $1 + 0 }'; else size_without "$1"; fi | awk '{ print $1 * 2 + 3145728 }')"
  free="$(df -Pk "$(dirname "${home}")" | awk 'NR == 2 { print $4 }')"
  [ "${free}" -gt "${needed}" ] || fail "not enough free disk space: $((needed / 1024)) MB needed, $((free / 1024)) MB free"
}

# Folder $1 to $2. tar and not cp: ferrets go on writing, and a file that changes or disappears under tar is its exit 1, while everything that
# makes a bad copy (a full disk above all) is 2.
copy_folder() {
  local omit=()
  [ "${3:-}" != leave-out ] || omit=(--anchored --no-wildcards-match-slash '--exclude=./state/ferrets/sessions/*/attachments/large' '--exclude=./state/ferrets/sessions/*/uploads')
  mkdir -m 700 "$2"
  set +e
  tar -C "$1" "${omit[@]}" --warning=no-file-changed --warning=no-file-removed --warning=no-file-ignored -cf - . | tar -C "$2" -xpf -
  parts=("${PIPESTATUS[@]}")
  set -e
  if [ "${parts[0]}" -gt 1 ] || [ "${parts[1]}" != 0 ]; then fail "the copy failed"; fi
  cmp -s "$1/home.json" "$2/home.json" || fail "the copy failed"
  sync -f "$2"
}

# Start it, and keep what it said: the last line of a start that failed is the reason a person reads. Into a file and not a pipe: a
# daemon that keeps the pipe would hold this script.
start_ferretry() {
  "${fy}" daemon restart >"${scratch}/start" 2>&1 9<&- && result=0 || result=1
  cat "${scratch}/start"
  return "${result}"
}

why_not() {
  [ ! -f "${scratch}/start" ] || awk 'NF { last = $0 }
    END { gsub(/\033\[[0-9;]*m/, "", last); sub(/^[^[:alnum:]~\/]+/, "", last); print substr(last, 1, 400) }' "${scratch}/start"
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
    if stage_programs "${keep}" && place_programs "${keep}"; then
      back=yes
      said="The installer did not finish, so the programs from before are back. Your data was not changed, and a copy of it is at ${copy}. Run this line again"
    fi
  fi
  # After anything but a good end it is started again without a look first: a stop that Ctrl-C cut off goes on by itself, so a
  # Ferretry that still answers now can be off a second later.
  if [ "${stopped}" = yes ] && [ -d "${home}" ] && { [ "${status}" != 0 ] || ! runs_well; }; then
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
    if [ "${back}" = yes ]; then
      rm -rf "${keep}"
      rm -f "${keep}.open"
    else
      find_copy
      if [ -n "${copy}" ] && [ "${status}" = 0 ]; then
        drop_older_programs "${programs}"
      elif [ -n "${copy}" ]; then
        said="${said%.}. The programs from before are at ${programs}. How to go back: ${how_back}"
      fi
    fi
  fi
  # It ended well: what runs now is a version to go back to.
  if [ "${status}" = 0 ] && [ -n "${home:-}" ] && runs_well; then rm -f "${home}"-before-*.programs.open; fi
  if [ -n "${staged}" ]; then
    for program in "${staged}"/*; do rm -f "${bin}/.$(basename "${program}").back"; done
  fi
  if [ "${off}" = yes ] && runs_well; then said="${said%.}. Ferretry was off and runs now"; fi
  rm -rf "${scratch}" ${work:+"${work}"}
  echo
  if [ "${status}" = 0 ]; then echo "${verdict} ${said%.}."; else echo "${verdict} ${said%.}." >&2; fi
  exit "${status}"
}

main "$@"
