#!/usr/bin/env bash
# run-update.sh <oldKey> <newKey> [runName]: ONE full rehearsal of "update a real data folder from OLD to NEW".
#   needs $UT_TREES/wt-<oldKey> and wt-<newKey> (addtree.sh). Everything of the run lives in $UT_TREES/runs/<runName>/ (home, userhome, logs, inv,
#   backup of the folder before the update). Never deletes anything; refuses an existing run name. Loopback port UT_PORT (7491): one run at a time.
#   Prints: seed result, the inventory diff before/after, the one STORE TABLE, the stores the boot log calls damaged, fyd --check, device + secret checks.
set -u
OLD=$1; NEW=$2; NAME=${3:-$1-$2-$(date +%m%d-%H%M)}
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest}
export UT_ROOT=$UT_TREES/runs/$NAME UT_FAKE_FROM=$NEW
[ -e "$UT_ROOT" ] && { echo "run folder exists: $UT_ROOT (pick another name)"; exit 2; }
mkdir -p "$UT_ROOT"
exec > >(tee "$UT_ROOT/report.txt") 2>&1   # the whole report is also kept in the run folder
T0=$(date +%s)
ut() { (cd "$UT_TREES/wt-$NEW" && direnv exec . bun "$HERE/ut.ts" "$@") 2>&1 | grep -av '^.\[0mdirenv\|^direnv' | cut -c1-420; }
dev() { (cd "$UT_TREES/wt-$NEW" && direnv exec . bun "$HERE/device.ts" "$@") 2>&1 | grep -av 'direnv' | cut -c1-300; }
echo "##### RUN $NAME: OLD=$OLD ($(git -C $UT_TREES/wt-$OLD rev-parse HEAD)) NEW=$NEW ($(git -C $UT_TREES/wt-$NEW rev-parse HEAD)) folder=$UT_ROOT/home"
ut prep
ut up "$OLD" 00-boot | head -3
echo "## SEED"; ut seed 1 "$OLD" | grep -a "FAIL\|seed phase"
ut down term
ut up "$OLD" 00-boot2 | head -1
ut seed 2 "$OLD" | grep -a "FAIL\|seed phase"
ut seed 3 "$OLD" | grep -a "FAIL\|seed phase"
dev pair "$OLD" | tail -1
echo "## BASELINE (OLD running)"; ut inv 00-old "$OLD" | tail -1; ut check "$OLD"; dev check "$OLD" | tail -3
START=$(date -u +%Y-%m-%dT%H:%M:%S)
OLDFY=$UT_TREES/cbin/$(git -C $UT_TREES/wt-$OLD rev-parse HEAD)/fy; NEWFY=$UT_TREES/cbin/$(git -C $UT_TREES/wt-$NEW rev-parse HEAD)/fy
cfy() { FY_HOME=$UT_ROOT/home HOME=$UT_ROOT/userhome FY_PORT=${UT_PORT:-7491} PATH=$UT_ROOT/bin:/usr/bin:/bin "$@" 2>&1 | cut -c1-300; }
if [ "${UT_PREOFF:-}" = 1 ]; then
  echo "## PRE-OFF: Work (board+agenda) OFF in the file and in the running OLD daemon, as on the owner's 5.0"
  ut down term
  cfy $OLDFY plugin off board --no-restart
  cfy $OLDFY plugin off agenda --no-restart
  ut up "$OLD" 05-work-off | head -1
  cfy $OLDFY board status
fi
if [ -n "${UT_PRESTEP:-}" ]; then
  echo "## PRE-STEP (OLD daemon running, only FY_HOME, no FY_URL): fy $UT_PRESTEP"
  cfy $OLDFY $UT_PRESTEP
fi
echo "## UPDATE: stop OLD (SIGTERM), cp -a backup, fyd --check of NEW, start NEW"
ut cycle "$NEW" 10-new 00-old term before-update
if [ -n "${UT_PRESTEP:-}" ]; then echo "## AFTER THE SWAP (NEW daemon): Work/Agenda"; cfy $NEWFY board status; cfy $NEWFY agenda ls; cfy $NEWFY terminal slots; fi
echo "## DEVICE"; dev check "$NEW" | tail -4; dev check "$OLD" | tail -2
ut down term
ut report "$UT_ROOT/backup-before-update" "${START}Z"
echo "##### RUN $NAME done in $(( $(date +%s) - T0 )) s; evidence in $UT_ROOT (logs/ inv/ backup-before-update/ home/)"
