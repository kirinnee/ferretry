#!/usr/bin/env bash
# One tiny REAL turn on every kind of runtime (walk step S17b). For lizzette, or with lizzette's explicit yes only.
#   seven-runtimes.sh <fy command> <folder> <runtime> [runtime...]        shows what it would start (starts NOTHING)
#   GO=1 seven-runtimes.sh <fy command> <folder> <runtime> [runtime...]   does it, one after the other
# It starts one ferret per runtime, all named "check", label morning-check, waits at most 3 minutes for its answer, stops only that
# ferret by its own id, and prints one row. It changes no setting and touches no other ferret.
set -u
FY=${1:?fy command}
DIR=${2:?folder}
shift 2
[ $# -gt 0 ] || {
  echo "name at least one runtime"
  exit 2
}
# Whose model must answer, by the runtime the owner made; "?" = unknown runtime: the model is printed, never judged.
family() { case "$1" in *minimax*) echo minimax ;; *deepseek* | ferretry-strict) echo deepseek ;; *glm*) echo glm ;; codex-*) echo gpt ;; claude-openrouter) echo sonnet ;; claude-default* | claude-you* | claude-login*) echo claude ;; *) echo "?" ;; esac }
# The model the ANSWER named (the daemon reads it from the harness, "observedModel"), waited for at most 20 s.
model_of() {
  local m="" i
  for i in 1 2 3 4 5; do
    m=$("$FY" status "$1" --json 2>/dev/null | jq -r ".observedModel // empty" 2>/dev/null)
    [ -n "$m" ] && break
    sleep 4
  done
  printf "%s" "${m:-none}"
}
if [ "${MODEL_OF:-}" != "" ]; then
  echo "$(model_of "$MODEL_OF")"
  exit 0
fi
BRIEF='hi. This is a short start check. Do no work and read no files. Answer with one short line that names your model, then run: fy signal done "CHECK OK"'
printf '%-28s %-9s %-9s %-6s %-5s %s\n' runtime started answered model secs note
bad=0
for rt in "$@"; do
  if [ "$rt" = claude-default-2 ] && [ "${ALLOW_DEFAULT_2:-0}" != 1 ]; then
    printf '%-28s left out (98%% of its week is used; ALLOW_DEFAULT_2=1 to run it)\n' "$rt"
    continue
  fi
  if [ "${GO:-0}" != 1 ]; then
    printf '%-28s would start a ferret named "check" in %s\n' "$rt" "$DIR"
    continue
  fi
  t0=$(date +%s)
  out=$("$FY" new --runtime "$rt" --name check --label morning-check --mode auto --cwd "$DIR" "$BRIEF" </dev/null 2>&1)
  rc=$?
  id=$(printf '%s\n' "$out" | grep -oE '\(m[a-z0-9]{7}-[a-z0-9]{8}\)' | head -1 | tr -d '()')
  if [ $rc -ne 0 ] || [ -z "$id" ]; then
    printf '%-28s %-9s %-9s %-6s %-5s %s\n' "$rt" NO - - "$(($(date +%s) - t0))" "$(printf '%s' "$out" | tr '\n' ' ' | cut -c1-160)"
    bad=1
    [ -n "$id" ] && "$FY" stop "$id" -r "morning check" >/dev/null 2>&1
    continue
  fi
  res=$("$FY" wait "$id" --timeout 180 --keep </dev/null 2>&1)
  wrc=$?
  # exit 0 = the ferret itself ran "fy signal done" (1 ended, 3 asks a person, 124 timeout); the words are printed when this fy prints them.
  if [ $wrc -eq 0 ]; then a=YES; else
    a=NO
    bad=1
  fi
  want=$(family "$rt")
  got=$(model_of "$id")
  if [ "$want" = "?" ]; then m="?"; elif printf '%s' "$got" | grep -qi -- "$want"; then m=RIGHT; else
    m=WRONG
    bad=1
  fi
  printf '%-28s %-9s %-9s %-6s %-5s %s\n' "$rt" YES "$a" "$m" "$(($(date +%s) - t0))" "answered by: $got (wanted: $want) | $id wait=$wrc $(printf '%s' "$res" | tr '\n' ' ' | cut -c1-110)"
  "$FY" stop "$id" -r "morning check" >/dev/null 2>&1
done
exit $bad
