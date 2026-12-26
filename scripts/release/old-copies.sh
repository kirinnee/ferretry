#!/usr/bin/env bash
set -euo pipefail

# Delete the old copies of the Ferretry folder that updates made. Linux only.
#
#   FY_HOME=<the folder> bash old-copies.sh
#
# `fy update` runs it after an update that ended well, when the owner turned it on (`removeOldCopies` in config/updates.yaml) and the
# version from before had run for ten minutes. Nothing else runs it.
#
# WHAT HOLDS (scripts/release/tests/old-copies.test.ts):
#   - Only a folder an update marked is ever touched: `<copy>.update-copy` beside it, written by `update.sh` and `nix-update.sh`,
#     holds a running number, the inode of the folder and the time. No mark, or one that does not fit: left alone.
#   - These stay: the three highest NUMBERS (a clock can be turned back, a number cannot), the newest one at least a day old, one
#     with a time in the future, and the ones `update.sh back` and `nix-update.sh back` would take.
#   - The yes of the owner is asked again before EACH delete, of the daemon that runs now: turned off meanwhile, off, or no answer
#     means nothing more is deleted.
#   - A copy in which anything was changed since its mark was written is somebody's work, no copy any more: left alone.
#   - The home itself, and a folder its state or config lives in, is never deleted, whatever its name.
#   - `-newer-` and `-back-` folders are never looked at: what a person did since an update is not a copy.
#   - It holds the lock of both update scripts, so no update and no way back runs beside it.
#   - A copy that is only half deleted never looks like a good one, and the next run finishes it.

main() {
  home="${FY_HOME:-${HOME}/.ferretry}"
  if [ "$(uname -s)" != Linux ] || [ ! -f "${home}/home.json" ]; then return 0; fi
  home="$(cd "${home}" && pwd -P)"
  # The same lock as update.sh and nix-update.sh.
  exec 9<"${home}/home.json"
  flock -n 9 || return 0
  umask 077
  log="${home}/logs/old-copies.log"
  now="$(date +%s)"

  finish_cut_off
  # The highest number first: "<number> <made> <folder>".
  marked="$(for mark in "${home}"-before-*.update-copy; do whole_copy "${mark}"; done | sort -rn)"
  [ -n "${marked}" ] || return 0
  back="$(way_back)"
  back_by_programs="$(way_back_by_programs)"
  place=0
  day_old=no
  while read -r _ made folder; do
    place=$((place + 1))
    age=$((now - made))
    keep=no
    [ "${place}" -gt 3 ] || keep=yes
    [ "${age}" -ge 0 ] || keep=yes
    [ "${folder}" != "${back}" ] || keep=yes
    [ "${folder}" != "${back_by_programs}" ] || keep=yes
    if [ "${day_old}" = no ] && [ "${age}" -ge 86400 ]; then
      day_old=yes
      keep=yes
    fi
    [ "${keep}" = yes ] || delete_copy "${folder}"
  done <<<"${marked}"
}

# One line on the screen, and in the log of the home with its time.
say() {
  echo "$1"
  echo "$(date '+%Y-%m-%d %H:%M:%S %z') $1" 2>/dev/null >>"${log}" || true
}

# The mark $1 as "number inode made", when it is a plain file of this person with exactly those three lines.
read_mark() {
  [ -f "$1" ] && [ ! -L "$1" ] && [ -O "$1" ] || return 1
  mapfile -t lines <"$1"
  [ "${#lines[@]}" = 3 ] || return 1
  for line in "${lines[@]}"; do [[ ${line} =~ ^[1-9][0-9]{0,17}$ ]] || return 1; done
  echo "${lines[*]}"
}

# Whether the folder $1 is the one of inode $2: a real folder of this person, on the disk of the folder it stands in.
is_marked_folder() {
  [ ! -L "$1" ] && [ -d "$1" ] && [ -O "$1" ] && [ "$(stat -c %d:%i "$1")" = "$(stat -c %d "$(dirname "$1")"):$2" ]
}

# Whether the home, its state or its config is the folder $1 or lives in it. One that cannot be told counts as a yes.
is_live() {
  for part in "${home}" "${home}/state" "${home}/config"; do
    if [ "${part}" -ef "$1" ]; then return 0; fi
    real="$(readlink -f "${part}")" || return 0
    case "${real}/" in "$1"/*) return 0 ;; esac
  done
  return 1
}

# The owner's yes, of the daemon that runs now and by its own `fy`. `daemon status` first: any other fy command would start a Ferretry
# that is off.
is_wanted() {
  fy daemon status </dev/null >/dev/null 2>&1 9<&- || return 1
  answer="$(timeout 30 fy update check --json </dev/null 2>/dev/null 9<&-)" || return 1
  grep -q '"removeOldCopies":true' <<<"${answer}"
}

# Whether nothing in the copy $1 was written after its mark, which the update writes last: tar keeps the old times. A second Ferretry
# that runs on the copy writes in it at once. When it cannot be told, it was.
is_untouched() {
  changed="$(find "$1" -newer "$1.update-copy" -print -quit 2>/dev/null)" && [ -z "${changed}" ]
}

say_touched() {
  say "📝 Left alone: $(basename "$1") was changed after it was made" >&2
}

# "number made folder" of the mark $1 when its copy is whole and really the one that was marked. Anything else is left alone, and
# said, except a copy a person deleted.
whole_copy() {
  folder="${1%.update-copy}"
  [[ ${folder#"${home}"} =~ ^-before-[0-9]{8}-[0-9]{6}$ ]] || return 0
  [ -e "${folder}" ] || [ -L "${folder}" ] || return 0
  if mark="$(read_mark "$1")"; then
    read -r number inode made <<<"${mark}"
    if is_marked_folder "${folder}" "${inode}" && [ -f "${folder}/home.json" ] && ! is_live "${folder}"; then
      if ! is_untouched "${folder}"; then
        say_touched "${folder}"
        return 0
      fi
      echo "${number} ${made} ${folder}"
      return 0
    fi
  fi
  say "📝 Left alone: $(basename "${folder}") is not the copy its mark names" >&2
}

# The copy `nix-update.sh back` would take: the last name with its file whose folder stands.
way_back() {
  found=""
  for marker in "${home}"-before-*.nix-generation; do
    if [ -d "${marker%.nix-generation}" ]; then found="${marker%.nix-generation}"; fi
  done
  echo "${found}"
}

# The copy `update.sh back` would take: the last name with both its programs and its data (`find_copy` there).
way_back_by_programs() {
  found=""
  for programs in "${home}"-before-*.programs; do
    if [ -f "${programs}/fy" ] && [ -f "${programs}/fyd" ] && [ -f "${programs%.programs}/home.json" ]; then found="${programs%.programs}"; fi
  done
  echo "${found}"
}

# A delete that was cut off: the folder has the name of an unfinished copy already, and its mark still stands.
finish_cut_off() {
  for mark in "${home}"-before-*.update-copy; do
    folder="${mark%.update-copy}"
    [[ ${folder#"${home}"} =~ ^-before-[0-9]{8}-[0-9]{6}$ ]] || continue
    [ ! -e "${folder}" ] && [ ! -L "${folder}" ] || continue
    if found="$(read_mark "${mark}")" && read -r _ inode _ <<<"${found}" && is_marked_folder "${folder}.part" "${inode}"; then
      if is_live "${folder}.part"; then continue; fi
      ask_or_stop
      remove_part "${folder}"
    fi
  done
}

# Asked before each delete, and the last word: without a yes the whole clean-up ends here.
ask_or_stop() {
  if ! is_wanted; then
    say "📝 No old copy is deleted: Ferretry does not say that you want it"
    exit 0
  fi
}

delete_copy() {
  ask_or_stop
  if is_live "$1"; then return 0; fi
  if ! is_untouched "$1"; then
    say_touched "$1"
    return 0
  fi
  # Its good name goes first, then what makes it a way back: from here on it is an unfinished copy to everybody.
  if [ -e "$1.part" ] || [ -L "$1.part" ] || ! mv -T "$1" "$1.part"; then
    say "📝 Left alone: $(basename "$1") could not be put aside"
    return 0
  fi
  remove_part "$1"
}

remove_part() {
  size="$(du -sh "$1.part" 2>/dev/null | cut -f1 || true)"
  say "🧹 Deleting the old copy $(basename "$1") (${size:-size not known})"
  # A folder without the right to write in it would keep its files.
  find "$1.part" -xdev -type d ! -perm -700 -exec chmod u+rwx {} + 2>/dev/null || true
  rm -f "$1.nix-generation"
  if rm -rf --one-file-system "$1.part" 2>/dev/null && [ ! -e "$1.part" ]; then
    # The old programs an update kept beside it when the new ones did not run: they belong to this copy.
    if [ ! -L "$1.programs" ] && [ -d "$1.programs" ] && [ -O "$1.programs" ]; then
      rm -rf --one-file-system "$1.programs" 2>/dev/null || true
    fi
    rm -f "$1.update-copy"
    say "🧹 Deleted the old copy $(basename "$1") (${size:-size not known})"
  else
    say "📝 The old copy $(basename "$1") could not be deleted whole. The next update tries again"
  fi
}

main "$@"
