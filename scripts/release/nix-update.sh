#!/usr/bin/env bash
# The first statements, so a download cut anywhere after them is noticed (`main` is called on the LAST line).
fy_nix_update_started=0
trap '[ "${fy_nix_update_started}" = 1 ] || { echo "❌ the download was cut short, so nothing was done. Run the line again." >&2; exit 1; }' EXIT
set -euo pipefail

# Update a Nix install of Ferretry 5 with a copy of its data first, and go back to that copy.
#
#   bash <(curl -fsSL --connect-timeout 30 --max-time 60 <this file at ONE fixed commit>) update [entry]
#   bash <(curl … the same …) back [entry]
#
# WHY A COPY: a newer build may change the files in the Ferretry folder, and an older build refuses files a newer one has
# changed. `nix profile rollback` brings back only the program, so going back needs the data of that time too.
#
# WHAT HOLDS, whatever fails (scripts/release/tests/nix-update.test.ts):
#   - It does nothing at all unless this is a Nix install of Ferretry 5: `home.json` in the folder, `fy` of version 5 and the
#     entry in the nix profile. A Ferretry 4 machine is refused before anything is stopped.
#   - No copy, no update. A copy gets its real name only when it is complete, and a daemon somebody started meanwhile
#     (any `fy` command in another terminal does that) makes it invalid.
#   - It starts Ferretry again only if it stopped it, and the last line says what is true after that.
#   - It deletes nothing. Going back moves the newer folder aside.
#   - The copy remembers the nix profile it belongs to, so going back finds that build even when the profile was changed since.
#
# Functions, against the shell rules' default: `main` keeps a cut download from running, and `finish` is the one way out
# after Ferretry was stopped.

main() {
  fy_nix_update_started=1
  mode="${1:-}"
  entry="${2:-v5}"
  stopped=no
  said="Nothing was changed."
  [ "${mode}" != update ] && [ "${mode}" != back ] && echo "❌ say what to do at the end of the line: update, or back" >&2 && exit 1
  trap finish EXIT

  home="${FY_HOME:-${HOME}/.ferretry}"
  refusal="❌ this is not a Nix install of Ferretry 5"
  [ ! -f "${home}/home.json" ] && echo "${refusal}: ${home} is not a Ferretry 5 folder" >&2 && exit 1
  home="$(cd "${home}" && pwd -P)"
  version="$(fy --version 2>/dev/null || true)"
  ! grep -Eq '(^|[^0-9.])5\.[0-9]' <<<"${version}" && echo "${refusal}: fy is ${version:-not there}" >&2 && exit 1
  profile_json="$(mktemp)"
  held="$(program_now)"
  [ -z "${held}" ] && echo "${refusal}: nix profile list has no entry called ${entry}" >&2 && exit 1

  stamp="$(date +%Y%m%d-%H%M%S)"
  "${mode}"
}

# One fact of the profile entry, read by nix itself: a fresh machine has no jq.
entry_fact() {
  FY_JSON="${profile_json}" FY_ENTRY="${entry}" nix eval --impure --raw --expr \
    "let e = (builtins.fromJSON (builtins.readFile (builtins.getEnv \"FY_JSON\"))).elements.\${builtins.getEnv \"FY_ENTRY\"}; in $1" 2>/dev/null || true
}

# The program the profile holds at this moment: what nix says it did is not taken for it.
program_now() {
  nix profile list --json >"${profile_json}" 2>/dev/null || true
  entry_fact 'builtins.head e.storePaths'
}

# The one way out. Ferretry runs again if this script stopped it, and only then is said how it ended.
finish() {
  status=$?
  trap - EXIT
  rm -f "${profile_json:-}"
  if [ "${stopped}" = yes ] && [ -d "${home}" ] && ! fy daemon restart; then
    status=1
    said="${said} But Ferretry did not start: run fy daemon logs"
  fi
  [ "${status}" = 0 ] && echo "✅ ${said}"
  [ "${status}" != 0 ] && echo "❌ NOT done. ${said}" >&2
  exit "${status}"
}

# Room for one more copy of $1 beside the folder, and as much again left over: a full disk would stop Ferretry itself.
need_space() {
  needed="$(($(du -sk "$1" | cut -f1) * 2))"
  free="$(df -Pk "${home}" | awk 'NR == 2 { print $4 }')"
  [ "${free}" -le "${needed}" ] && echo "❌ not enough free disk space: $((needed / 1024)) MB needed, $((free / 1024)) MB free" >&2 && exit 1
  return 0
}

update() {
  copy="${home}-before-${stamp}"
  echo "📝 This updates Ferretry on this computer, and keeps a copy of your data first."
  echo "📝 1. It gets the newest version while Ferretry goes on running."
  echo "📝 2. It stops Ferretry for a moment and copies ${home} to ${copy}."
  echo "📝 3. It starts Ferretry again on the new version. Your ferrets go on running."
  echo "📝 4. It deletes nothing. To go back later, run this line again with back at its end instead of update."

  # Built BEFORE anything stops: a failing build costs nothing, and the pause is short.
  flake="$(entry_fact e.originalUrl)#$(entry_fact e.attrPath)"
  built="$(nix build --no-link --print-out-paths --refresh "${flake}")"
  if [ "${built}" = "${held}" ]; then
    said="You already have the newest version. Nothing was changed."
    return 0
  fi
  need_space "${home}"
  # The number of the present generation of the profile: ~/.nix-profile -> …/profile -> profile-16-link.
  generation="$(basename "$(readlink "$(readlink "${HOME}/.nix-profile")")" | sed -n "s/^.*-\([0-9][0-9]*\)-link\$/\1/p")"
  [ -z "${generation}" ] && echo "❌ could not read which nix profile you have now, so there would be no way back" >&2 && exit 1

  stopped=yes
  fy daemon stop
  echo "📦 Copying your data"
  cp -a "${home}" "${copy}.part"
  fy daemon status >/dev/null 2>&1 && echo "❌ Ferretry was started while its data was copied (a fy command in another terminal does that); the copy at ${copy}.part is not good" >&2 && exit 1
  printf '%s\n%s\n' "${generation}" "${held}" >"${copy}.nix-generation"
  mv "${copy}.part" "${copy}"
  said="Your data is complete, and a copy of it is at ${copy}"
  nix profile upgrade --refresh "${entry}"
  [ "$(program_now)" = "${held}" ] && echo "❌ nix still holds the old version" >&2 && exit 1
  said="Ferretry is updated. The copy from before is at ${copy}"
}

back() {
  # Only finished copies: a name that ends in a digit, never one that ends in .part or .nix-generation.
  copy="$(find "$(dirname "${home}")" -maxdepth 1 -type d -name "$(basename "${home}")-before-*[0-9]" | sort | tail -n 1)"
  [ -z "${copy}" ] && echo "❌ there is no copy beside ${home}" >&2 && exit 1
  # Its generation is NAMED: a plain rollback goes to the number before, which any other change to the profile moves.
  { read -r generation && read -r program; } <"${copy}.nix-generation"
  [ ! -e "$(readlink "${HOME}/.nix-profile")-${generation}-link" ] && echo "❌ the version of that copy was cleaned from Nix (generation ${generation})" >&2 && exit 1
  newer="${home}-newer-${stamp}"
  socket="${home}/state/terminals/tmux.sock"
  # A ferret's terminal is called fy-<id>; anything else on this server is no ferret.
  ferrets="$({ tmux -S "${socket}" list-sessions -F '#{session_name}' 2>/dev/null || true; } | { grep -c '^fy-' || true; })"

  echo "📝 This goes back to the version and the data of ${copy}."
  echo "📝 1. It ends the ferrets that run now (${ferrets}). They do not start again by themselves: fy resume <name> wakes one."
  echo "📝 2. What you did since that copy is not in Ferretry any more. It is kept in ${newer}."
  echo "📝 3. Programs you installed with nix since then leave your profile too."
  echo "📝 4. It deletes nothing."
  echo "📝 Press Enter to go back, or Ctrl-C to leave everything as it is."
  ! read -r _ && echo "❌ nobody answered: run it in a terminal" >&2 && exit 1
  need_space "${copy}"

  # A whole second copy first, so the folder is missing only between two renames and the copy itself stays.
  cp -a "${copy}" "${home}-back-${stamp}"
  stopped=yes
  fy daemon stop
  # Ferrets outlive the daemon: without this they would go on writing into the folder that is moved aside.
  tmux -S "${socket}" kill-server 2>/dev/null || true
  nix profile rollback --to "${generation}"
  [ "$(program_now)" != "${program}" ] && echo "❌ nix did not go back to the version of that copy" >&2 && exit 1
  said="The version is the older one, but the data was not changed: run this line again"
  mv "${home}" "${newer}"
  said="Your newer data is at ${newer}, the older data at ${home}-back-${stamp}: rename one of them to ${home}, then run fy daemon restart"
  mv "${home}-back-${stamp}" "${home}"
  said="You are back. What you did since the copy is kept in ${newer}. Your ferrets are stopped: fy resume <name> wakes one"
}

main "$@"
