#!/usr/bin/env bash
# The first statements, so a download cut anywhere after them is noticed (`main` is called on the LAST line).
fy_nix_update_started=0
trap '[ "${fy_nix_update_started}" = 1 ] || { echo "❌ the download was cut short, so nothing was done. Run the line again." >&2; exit 1; }' EXIT
set -euo pipefail

# Update a Nix install of Ferretry 5 on Linux with a copy of its data first, and go back to that copy.
#
#   bash <(curl -fsSL --connect-timeout 30 --max-time 60 <this file at ONE fixed commit>) update [entry]
#   bash <(curl … the same …) back [entry]
#
# WHY A COPY: a newer build may change the files in the Ferretry folder, and an older build refuses files a newer one has
# changed. `nix profile rollback` brings back only the program, so going back needs the data of that time too.
#
# WHAT HOLDS, whatever fails (scripts/release/tests/nix-update.test.ts):
#   - It does nothing at all unless this is a Nix install of Ferretry 5: `home.json` in the folder, `fy` of version 5, and
#     that `fy` is the one of the entry in the nix profile. A Ferretry 4 machine is refused before anything is stopped.
#   - No copy, no update. A copy gets its real name only when it is complete and on the disk. A daemon somebody started
#     meanwhile (any `fy` command in another terminal does that) makes it invalid.
#   - Ferretry runs when this ends, also when it was off before, and the last line says what is true. When it does not start, that
#     line says why, and how to go back.
#   - It deletes nothing. Going back moves the newer folder aside, and only once no ferret writes into it any more.
#   - What nix says it did is checked before "updated" is said and before any data moves. The copy remembers the nix
#     generation it belongs to: a plain rollback goes to the number before, which any other change to the profile moves.
#
# Functions, against the shell rules' default: `main` keeps a cut download from running, `finish` is the one way out after
# Ferretry was stopped, and `update` and `back` share the steps between them.

fail() {
  echo "❌ $1" >&2
  exit 1
}

main() {
  fy_nix_update_started=1
  # An official Nix comes with the commands this needs switched off. Added to what the person set, for every call below.
  [ -z "${NIX_CONFIG:-}" ] || NIX_CONFIG+=$'\n'
  export NIX_CONFIG="${NIX_CONFIG:-}extra-experimental-features = nix-command flakes"
  mode="${1:-}"
  entry="${2:-}"
  stopped=no
  off=no
  updated=no
  said="Nothing was changed."
  meanwhile="Ferretry was started meanwhile (any fy command in another terminal does that). Close it, then run this line again"
  scratch="$(mktemp -d)"
  trap finish EXIT
  # Ctrl-C or a closed terminal at any point: still through `finish`, and never called done.
  trap 'exit 130' INT
  trap 'exit 129' HUP
  trap 'exit 143' TERM
  case "${mode}" in update | back) ;; *) fail "say what to do at the end of the line: update, or back" ;; esac
  # The time of the commit of the programs this one comes from: only digits, or the line is refused before it starts.
  if [ -n "${FY_UPDATE_STAMP+x}" ]; then
    case "${FY_UPDATE_STAMP}" in '' | 0* | *[!0-9]*) fail "FY_UPDATE_STAMP must be a time in seconds, digits only, not ${FY_UPDATE_STAMP}" ;; esac
    [ "${#FY_UPDATE_STAMP}" -le 12 ] || fail "FY_UPDATE_STAMP must be a time in seconds, digits only, not ${FY_UPDATE_STAMP}"
  fi

  home="${FY_HOME:-${HOME}/.ferretry}"
  refusal="this is not a Nix install of Ferretry 5"
  case "${home}" in /*) ;; *) fail "FY_HOME must be a full path, not ${home}" ;; esac
  # A run of `back` that was cut off between its two renames leaves no folder at all, and the newest data beside it.
  if [ ! -e "${home}" ]; then
    # Looked for beside the real folder: a link stays when its target is moved.
    real="$(readlink -m "${home}")"
    moved="$(find "$(dirname "${real}")" -maxdepth 1 -type d -name "$(basename "${real}")-newer-*" 2>/dev/null | sort | tail -n 1 || true)"
    [ -z "${moved}" ] || fail "${real} is missing: going back was cut off. Your data is safe at ${moved}. Run mv -T ${moved@Q} ${real@Q}, then this line again"
  fi
  [ -f "${home}/home.json" ] || fail "${refusal}: ${home} is not a Ferretry 5 folder"
  # Ferretry itself keeps the name it was given, also when that is a link: its terminals carry this one.
  named="${home%/}"
  home="$(cd "${home}" && pwd -P)"
  version="$(fy --version 2>/dev/null || true)"
  grep -Eq '(^|[^0-9.])5\.[0-9]' <<<"${version}" || fail "${refusal}: fy is ${version:-not there}"
  [ -n "${entry}" ] || entry="$(entry_of_fy)"
  held="$(program_now)"
  [ -n "${held}" ] || fail "${refusal}: nix profile list has no entry called ${entry}"
  [ "$(readlink -f "$(command -v fy)")" = "$(readlink -f "${held}/bin/fy")" ] || fail "${refusal}: fy is $(command -v fy), not the one of the nix entry ${entry}"
  [ -z "${FY_DAEMON_BIN:-}" ] || fail "FY_DAEMON_BIN names another program: run unset FY_DAEMON_BIN, then this line again"
  [ "$(uname -s)" = Linux ] || fail "this line is for Linux"
  ! mountpoint -q "${home}" || fail "${home} is a disk of its own, so it cannot be moved aside"
  # A shell of su, sudo or cron has no way to the person's services: every start would fail there, after the stop.
  if [ -e "${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user/fyd.service" ] && ! systemctl --user show-environment >/dev/null 2>&1; then
    fail "this shell cannot reach the service Ferretry runs in (a shell of su, sudo or cron cannot): log in as yourself, for example over SSH, then run this line again"
  fi

  # Two runs at once would copy each other's halves. The lock goes when this shell ends; the daemon it starts never keeps it.
  exec 9<"${home}/home.json"
  flock -n 9 || fail "an update runs already"

  stamp="$(date +%Y%m%d-%H%M%S)"
  "${mode}"
}

# One fact of the profile entry, read by nix itself: a fresh machine has no jq.
entry_fact() {
  FY_JSON="${scratch}/profile.json" FY_ENTRY="${entry}" nix eval --impure --raw --expr \
    "let e = (builtins.fromJSON (builtins.readFile (builtins.getEnv \"FY_JSON\"))).elements.\${builtins.getEnv \"FY_ENTRY\"}; in $1" 2>/dev/null || true
}

# The entry of the nix profile whose program `fy` is, whatever it is called; v5, as the install line names it, when none is found.
entry_of_fy() {
  program="$(readlink -f "$(command -v fy)")"
  nix profile list --json >"${scratch}/profile.json" 2>/dev/null || true
  # shellcheck disable=SC2016 # what is in the quotes is Nix, not the shell
  FY_JSON="${scratch}/profile.json" nix eval --impure --raw --expr \
    'let e = (builtins.fromJSON (builtins.readFile (builtins.getEnv "FY_JSON"))).elements; in builtins.concatStringsSep "" (builtins.concatMap (n: map (p: "${n} ${p}\n") e.${n}.storePaths) (builtins.attrNames e))' \
    >"${scratch}/entries" 2>/dev/null || true
  while read -r name path; do
    if [ "$(readlink -f "${path}/bin/fy")" = "${program}" ]; then
      printf %s "${name}"
      return 0
    fi
  done <"${scratch}/entries"
  printf v5
}

# When the newest version of the flake was made (its commit's time), read by nix itself. Empty when it cannot be read, and also when
# GitHub did not answer and nix took what it knew before: an old answer must never say "you have the newest".
newest_made() {
  warning="$(nix flake metadata --refresh --json "$1" 2>&1 >"${scratch}/flake.json")" || return 0
  ! grep -E 'using cached version|continuing with the most recent version' >/dev/null <<<"${warning}" || return 0
  made="$(FY_JSON="${scratch}/flake.json" nix eval --impure --raw --expr \
    'toString (builtins.fromJSON (builtins.readFile (builtins.getEnv "FY_JSON"))).lastModified' 2>/dev/null || true)"
  case "${made}" in '' | *[!0-9]*) ;; *) printf %s "${made}" ;; esac
}

# The program the profile holds at this moment.
program_now() {
  nix profile list --json >"${scratch}/profile.json" 2>/dev/null || true
  entry_fact 'builtins.head e.storePaths'
}

is_running() {
  fy daemon status >/dev/null 2>&1
}

# It answers, and its service owns it: a bare one that somebody's fy command started ends with nobody to start it again.
runs_well() {
  answer="$(fy daemon status 2>/dev/null)" && ! grep -q OUTSIDE <<<"${answer}"
}

# Start it, and keep what it said: the last line of a start that failed is the reason a person reads. Into a file and not a pipe: a
# daemon that keeps the pipe would hold this script.
start_ferretry() {
  fy daemon restart >"${scratch}/start" 2>&1 9<&- && result=0 || result=1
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
  if [ "${stopped}" = yes ] && [ -d "${home}" ]; then
    # Asked again: a fy command in another terminal may be starting Ferretry at this moment, outside its service, and a
    # restart that meets one half started fails. The next one finds it running and puts it under the service.
    # A restart also gives up on a service that is only slow to settle, so it is looked at once more before the next try.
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
      said="${said%.}. But Ferretry does not run as it should yet${reason:+: ${reason%.}}. Wait a minute and run fy daemon status. If it is off or outside its service, close every other terminal that uses fy and run fy daemon restart"
      [ "${updated}" = no ] || said="${said}. How to go back: https://github.com/kirinnee/ferretry/blob/rebuild/preview/docs/updating.md#going-back-to-an-older-build"
    elif [ "${off}" = yes ]; then
      said="${said%.}. Ferretry was off and runs now"
    fi
  fi
  rm -rf "${scratch}"
  # Nix can leave its progress on an open row: the last line gets one of its own.
  echo
  if [ "${status}" = 0 ]; then echo "${verdict} ${said}"; else echo "${verdict} ${said}" >&2; fi
  exit "${status}"
}

# A stop that is refused (a folder the service does not serve) leaves Ferretry running, and that is what is said.
stop_ferretry() {
  if ! is_running && [ ! -e "${home}/run/daemon.json" ]; then off=yes; fi
  stopped=yes
  if ! fy daemon stop; then
    if is_running; then stopped=no; fi
    fail "Ferretry could not be stopped"
  fi
  touch "${scratch}/stopped"
}

# An update ends with Ferretry on, whatever comes of it, also after a run that was cut off (power, a closed window) before the start.
start_if_off() {
  is_running || {
    off=yes
    stopped=yes
  }
}

# A daemon of this folder that lives, also one that is only starting: it says so in `run/` once it is up, seconds after it began
# to change other files. Known by its program and its folder, so one of another FY_HOME is not meant. Looked at, never ended.
# A daemon's helpers run the same program with a word of their own, and may name no FY_HOME whatever folder they serve: they are
# left out by that word. A word this list does not know counts as a daemon: that refuses, and lets nothing slip through.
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
  done < <(find /proc/[0-9]*/exe \( -lname '*/fyd' -o -lname '*/.fyd-wrapped' \) 2>/dev/null || true)
  return 1
}

# `run/` changes at every start and stop of the daemon: this sees one that came and went, and one that does not answer yet.
# By the write time and the change time: a daemon that takes its lock only sets the rights of that file.
# One that starts this very moment writes there a little later, so the look waits for it.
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

# Room for one more copy of $1 beside the folder, and as much again left over: a full disk would stop Ferretry itself.
# Without the large files and unfinished uploads when the home is copied for an update; the whole of a copy (`whole`) when it is copied back.
# A file a ferret removes while it is counted makes du complain, and changes nothing.
need_space() {
  needed="$(if [ "${2:-}" = whole ]; then { du -sk "$1" 2>/dev/null || true; } | awk 'END { print $1 + 0 }'; else size_without "$1"; fi | awk '{ print $1 * 2 }')"
  free="$(df -Pk "$(dirname "${home}")" | awk 'NR == 2 { print $4 }')"
  [ "${free}" -gt "${needed}" ] || fail "not enough free disk space: $((needed / 1024)) MB needed, $((free / 1024)) MB free"
}

# Copy folder $1 to $2, complete and on the disk. tar and not cp: ferrets go on writing, and a file that changes or
# disappears under tar is its exit 1, while everything that makes a bad copy (a full disk above all) is 2.
copy_folder() {
  local omit=()
  [ "${3:-}" != leave-out ] || omit=(--anchored --no-wildcards-match-slash '--exclude=./state/ferrets/sessions/*/attachments/large' '--exclude=./state/ferrets/sessions/*/uploads')
  mkdir -m 700 "$2"
  set +e
  tar -C "$1" "${omit[@]}" --warning=no-file-changed --warning=no-file-removed --warning=no-file-ignored -cf - . | tar -C "$2" -xpf -
  parts=("${PIPESTATUS[@]}")
  set -e
  if [ "${parts[0]}" -gt 1 ] || [ "${parts[1]}" != 0 ]; then fail "the copy failed"; fi
  # Not every tar means the same by 1: a copy without the first file of the folder is none.
  cmp -s "$1/home.json" "$2/home.json" || fail "the copy failed"
  sync -f "$2"
}

update() {
  copy="${home}-before-${stamp}"
  echo "📝 This updates Ferretry on this computer, and keeps a copy of your data first."
  echo "📝 1. It gets the newest version while Ferretry goes on running."
  echo "📝 2. It stops Ferretry for a moment and copies ${home} to ${copy}."
  echo "📝 3. It starts Ferretry again on the new version. Your ferrets go on running."
  echo "📝 4. ${FY_UPDATE_OLD_COPIES:-It deletes nothing.} To go back later, run this line again with back at its end instead of update."
  say_large "${home}"

  start_if_off
  # Built BEFORE anything stops: a failing build costs nothing, and the pause is short.
  flake="$(entry_fact e.originalUrl)#$(entry_fact e.attrPath)"
  # Never backwards: asked to move on from programs of a known time, it takes only a version made AFTER it, and looks before the build.
  if [ -n "${FY_UPDATE_STAMP:-}" ]; then
    newest="$(newest_made "${flake%%#*}")"
    [ -n "${newest}" ] || fail "could not read when the newest version was made, so nobody knows whether it is newer than yours"
    if [ "${newest}" -le "${FY_UPDATE_STAMP}" ]; then
      said="You already have the newest version of ${flake}. Nothing was changed."
      return 0
    fi
  fi
  # Nix says why on its own; the line after it says what that means, before the verdict.
  built="$(nix build --no-link --print-out-paths --refresh "${flake}")" || fail "the new version could not be built"
  if [ "${built}" = "${held}" ]; then
    # GitHub answers a computer only so often in an hour. Nix then takes what it knew before, and says so in passing.
    if nix flake metadata --refresh "${flake%%#*}" 2>&1 >/dev/null | grep -E 'using cached version|continuing with the most recent version' >/dev/null; then
      fail "GitHub did not answer just now, so nobody knows whether there is a newer version. Try again in an hour"
    fi
    said="You already have the newest version of ${flake}. Nothing was changed."
    return 0
  fi
  need_space "${home}"
  # The number of the present generation of the profile: ~/.nix-profile -> …/profile -> profile-16-link.
  generation="$(basename "$(readlink "$(readlink "${HOME}/.nix-profile")")" | sed -n 's/^.*-\([0-9][0-9]*\)-link$/\1/p')"
  [ -n "${generation}" ] || fail "could not read which nix profile you have now, so there would be no way back"

  stop_ferretry
  echo "📦 Copying your data"
  said="Your data was not changed. An unfinished copy is at ${copy}.part: you may delete it"
  copy_folder "${home}" "${copy}.part" leave-out
  still_stopped
  printf '%s\n%s\n' "${generation}" "${held}" >"${copy}.nix-generation"
  mv -T "${copy}.part" "${copy}"
  mark_copy
  sync -f "${copy}.nix-generation"
  said="Your data was not changed, and a copy of it is at ${copy}"
  nix profile upgrade --refresh "${entry}"
  now="$(program_now)"
  [ -n "${now}" ] || fail "nix does not say which version it holds now"
  [ "${now}" != "${held}" ] || fail "nix still holds the old version"
  updated=yes
  said="Ferretry is updated. The copy from before is at ${copy}"
}

# What tells this copy from any other folder, for old-copies.sh: a running number, which no clock can turn back, the folder itself and
# the time. A mark that cannot be written costs nothing: that copy is then never deleted.
mark_copy() {
  last=0
  for mark in "${home}"-before-*.update-copy; do
    number="$(head -n 1 "${mark}" 2>/dev/null | grep -E '^[1-9][0-9]{0,17}$' || true)"
    [ "${number:-0}" -le "${last}" ] || last="${number}"
  done
  printf '%s\n%s\n%s\n' "$((last + 1))" "$(stat -c %i "${copy}")" "$(date +%s)" >"${copy}.update-copy" || true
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

back() {
  # Only finished copies have this file beside them. The newest one whose folder still stands: a person may delete copies.
  copy=""
  while IFS= read -r marker; do
    if [ -d "${marker%.nix-generation}" ]; then copy="${marker%.nix-generation}"; fi
  done < <(find "$(dirname "${home}")" -maxdepth 1 -type f -name "$(basename "${home}")-before-*.nix-generation" | sort)
  [ -n "${copy}" ] || fail "there is no copy beside ${home}"
  { read -r generation && read -r program; } <"${copy}.nix-generation"
  [ -e "$(readlink "${HOME}/.nix-profile")-${generation}-link" ] || fail "the version of that copy was cleaned from Nix (generation ${generation})"
  aside="${home}-newer-${stamp}"
  second="${home}-back-${stamp}"
  socket="${home}/state/terminals/tmux.sock"
  ferrets=0
  if [ -S "${socket}" ]; then
    command -v tmux >/dev/null || fail "tmux is not there, so the running ferrets could not be ended"
    # By its tty, and by TMUX for a shell that was started from one (screen, a pipe): `back` would wait for itself.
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
  echo "📝 3. A login you renewed since then may ask you to sign in again, and programs you installed with nix since then leave your profile."
  echo "📝 4. The app in your browser stays new. If it then asks for an update, it cannot use this older version: only fy in the terminal works until you update again."
  echo "📝 5. A browser or phone you removed since that copy can get in again, and one you paired since then must be paired again. When you are back, look with fy device ls and remove what should not be there with fy device revoke <id>."
  echo "📝 6. It deletes nothing."
  echo "📝 Press Enter to go back, or Ctrl-C to leave everything as it is."
  read -r _ || fail "nobody answered: run it in a terminal"
  need_space "${copy}" whole

  # A whole second copy first, so the folder is missing only between two renames and the copy itself stays.
  said="Nothing was changed. An unused second copy is at ${second}: you may delete it"
  copy_folder "${copy}" "${second}"
  stop_ferretry
  said="Your data was not changed, but your ferrets were ended. An unused second copy is at ${second}: you may delete it"
  end_ferrets
  nix profile rollback --to "${generation}"
  said="The version may be the older one, but your data was not changed: run this line again"
  [ "$(program_now)" = "${program}" ] || fail "nix did not go back to the version of that copy"
  still_stopped
  # From here to the end nothing interrupts: the folder is missing between the two renames.
  trap '' INT HUP TERM
  # -T: a folder that appeared at the target is a failure, never a place to move into.
  mv -T "${home}" "${aside}"
  said="Your newer data is at ${aside}, the older data at ${second}: rename one of them to ${home}, then run fy daemon restart"
  mv -T "${second}" "${home}"
  take_large_over
  sync -f "${home}" || true
  # One that began before the renames may show only now, and it can be the newer version on the older data. The folders stay as
  # they are, it runs in one of them. The copy was not touched, so the next run starts from clean older data.
  said="The older version and the older data are in place, but another Ferretry was already using them. The copy ${copy} is untouched, and what you did since it is kept in ${aside}${large_note}"
  sleep 3
  if is_running || is_starting; then fail "${meanwhile}"; fi
  said="You are back. What you did since the copy is kept in ${aside}. Some ferrets may be stopped: fy ps shows them, fy resume <name> wakes one${large_note}"
}

main "$@"
