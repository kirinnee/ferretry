#!/bin/sh
# ending.sh <outdir> <a|b|c|d> <runtime> — run INSIDE a fresh ferret's pane; ONE ending per ferret.
OUT=$1
SC=$2
RT=$3
T=$OUT/end-$SC.txt
: >"$T"
run() {
  o=$(timeout 40 sh -c "$1" 2>&1 </dev/null)
  rc=$?
  printf 'rc=%s  %s\n   -> %s\n' "$rc" "$1" "$(printf '%s' "$o" | head -n 2 | tr '\n' '|' | cut -c1-200)" >>"$T"
}
ME=$FY_SESSION_ID
printf '%s' "$ME" >"$OUT/end-$SC.id"
case $SC in
a) run 'fy signal done "ending a"' ;;
b)
  run "fy stop children $ME --yes"
  run 'fy signal done "ending b"'
  ;;
c)
  run 'fy signal help "ending c"'
  run "fy status $ME"
  ;;
d)
  run 'fy new --runtime '"$RT"' --name h1 "stand-in helper 1"'
  run 'fy new --runtime '"$RT"' --name h2 "stand-in helper 2"'
  run "fy status --subtree"
  run 'fy signal done "ending d"'
  ;;
esac
: >"$OUT/end-$SC.finished"
