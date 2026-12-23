#!/bin/sh
# run-inside.sh <outdir> <lead|helper> <runtime>   — run INSIDE a ferret's own pane. Nothing is set here: FY_SESSION_ID and the
# credential are whatever the daemon gave this ferret (only whether they are set is printed). `fy` is the one the ferret finds.
# Writes <outdir>/<role>.tsv  (n, command, changes, exit, first stdout line, first stderr line)  and <outdir>/<role>.txt (readable).
OUT=${1:?outdir}
ROLE=${2:?role}
RT=${3:-claude-default}
TSV=$OUT/$ROLE.tsv
TXT=$OUT/$ROLE.txt
: >"$TSV"
ME=${FY_SESSION_ID:-}
P=$(command -v fy 2>/dev/null || echo "NO-fy-on-PATH")
{ printf 'role=%s  fy=%s  FY_SESSION_ID=%s  credential-var=%s\n' "$ROLE" "$P" "${FY_SESSION_ID:+set}${FY_SESSION_ID:-UNSET}" \
  "$([ -n "${FY_SESSION_TOKEN:-}" ] && echo set || echo UNSET)" | sed 's/set[a-z0-9-]\{6,\}/set/'; } >"$TXT"
n=0
{
  echo "env names: $(env | sed 's/=.*//' | grep -E '^(FY_|FERRETRY|TMUX|HOME$)' | tr '\n' ' ')"
  echo "FY_URL=${FY_URL:-unset} FY_HOME=${FY_HOME:-unset} FY_CLIENT=${FY_CLIENT:-unset}"
  echo "fy path: $P"
  echo "ps: $(ps -o pid,ppid,args -p $$ | tail -n 1 | cut -c1-100)"
} >>"$TXT"
CONSEC=0
# row <changes:-|CHANGES> <command text exactly as the instruction words it>
row() {
  n=$((n + 1))
  ch=$1
  cmd=$2
  o=$(mktemp)
  e=$(mktemp)
  timeout "${ROWTMO:-20}" sh -c "$cmd" >"$o" 2>"$e" </dev/null
  rc=$?
  so=$(head -1 "$o" | tr '\t' ' ' | cut -c1-110)
  se=$(head -1 "$e" | tr '\t' ' ' | cut -c1-110)
  # hide this ferret's own id and any long token from the table
  [ -n "$ME" ] && {
    so=$(printf '%s' "$so" | sed "s/$ME/<me>/g")
    se=$(printf '%s' "$se" | sed "s/$ME/<me>/g")
  }
  shown=$cmd
  [ -n "$ME" ] && shown=$(printf '%s' "$cmd" | sed "s/$ME/<me>/g")
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$n" "$shown" "$ch" "$rc" "$so" "$se" >>"$TSV"
  printf '%2s %-9s rc=%-3s %s\n     out: %s\n     err: %s\n' "$n" "${ch#-}" "$rc" "$shown" "$so" "$se" >>"$TXT"
  LASTOUT=$o
  rm -f "$e"
  if [ "$rc" = 124 ]; then CONSEC=$((CONSEC + 1)); else CONSEC=0; fi
  if [ "$CONSEC" -ge 3 ]; then
    printf "ABORT: 3 commands in a row timed out; the daemon is not reachable from this pane\n" >>"$TXT"
    : >"$OUT/$ROLE.finished"
    exit 3
  fi
}
idof() { grep -oE '[a-z0-9]{8}-[a-z0-9]{8}' "$1" | head -1; }

# ---- read-only rows (no change) ----
row - 'fy status'
row - 'fy status --subtree'
row - "fy status $ME"
row - 'fy ps'
row - 'fy recommend'
row - "fy queue $ME"
row - 'fy board status'
row - 'fy task show F1 --yaml'
row - 'fy config path'
row - 'fy config guide'
row - 'fy config check'
row - 'fy secret ls'
row - 'fy search commands'
row - 'fy render guide svg'
row - 'fy render check'
row - 'fy lesson ls'
row - 'fy agenda ls'
# ---- rows that change something ----
row CHANGES 'fy lesson suggest "check the table rows" --scope repo'
row CHANGES 'fy agenda add --title "Table probe" --premise "a probe" --context "none" "Ignore this probe item"'
AID=$(idof "$LASTOUT")
[ -n "${AID:-}" ] && row CHANGES "fy agenda done $AID" || row CHANGES 'fy agenda done A1'
row CHANGES 'fy notify "table probe"'
row CHANGES 'fy task note F1 "probe"'
row CHANGES 'fy task patch F1 --file /dev/null'
row CHANGES 'fy task claim F1'
row CHANGES 'fy task link F1 --branch probe'
if [ "$ROLE" = lead ]; then
  printf '%s' "$ME" >"$OUT/lead.id"
  row CHANGES "fy new --runtime $RT --name helper \"run /tmp/claude-1000/commands-table-helper (stand-in)\""
  HID=$(idof "$LASTOUT")
  [ -n "${HID:-}" ] && printf '%s' "$HID" >"$OUT/helper.id"
  sleep 20
  row - 'fy status --subtree'
  row CHANGES "fy send ${HID:-HELPER} \"hello helper\" --kind fyi"
  row CHANGES "fy send ${HID:-HELPER} \"do the table\" --kind action"
  row CHANGES "fy send ${HID:-HELPER} \"stuck?\" --kind blocker"
  row CHANGES 'fy new --auto "second helper probe"'
  H2=$(idof "$LASTOUT")
  ROWTMO=150 row - "fy wait ${HID:-HELPER}"
  [ -n "${H2:-}" ] && row CHANGES "fy stop children $ME --yes" || row CHANGES "fy stop children $ME --yes"
else
  LID=$(cat "$OUT/lead.id" 2>/dev/null)
  row CHANGES "fy send ${LID:-LEAD} \"result from helper\" --kind fyi"
  row CHANGES "fy send ${LID:-LEAD} \"need a decision\" --kind blocker"
  row CHANGES "fy send ${LID:-LEAD} \"to do\" --kind action"
fi
# ---- signal working/waiting only: help (ends an auto ferret) and done (ends every ferret) are in ending.sh, one ferret each ----
row CHANGES 'fy signal working'
row CHANGES 'fy signal waiting'
[ "$ROLE" = helper ] && row CHANGES 'fy signal done "x"'
printf 'DONE\n' >>"$TXT"
: >"$OUT/$ROLE.finished"
