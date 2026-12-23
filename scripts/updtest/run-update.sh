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
if [ "${UT_PREON:-}" = 1 ]; then
  echo "## PRE-ON: Work (board+agenda) ON in the file and in the running OLD daemon, as on the owner's machine"
  cfy $OLDFY plugin on board --no-restart
  ut down term
  ut up "$OLD" 05-work-on | head -1
  cfy $OLDFY board status
fi
if [ "${UT_PREOFF:-}" = 1 ]; then
  echo "## PRE-OFF: Work (board+agenda) OFF in the file and in the running OLD daemon, as on the owner's 5.0"
  cfy $OLDFY plugin off board --no-restart
  cfy $OLDFY plugin off agenda --no-restart
  ut down term
  ut up "$OLD" 05-work-off | head -1
  cfy $OLDFY board status
fi
if [ "${UT_VOICE:-}" = 1 ]; then
  echo "## VOICE: a voice.yaml with EVERY field set, written while the OLD daemon is stopped, then OLD started on it"
  ut down term
  cat > "$UT_ROOT/home/config/voice.yaml" <<'VY'
replyVoice:
  provider: elevenlabs
  elevenlabs:
    voiceId: Ut1234567890abc
    voiceName: Made Up Voice
    model: eleven_flash_v2_5
    dailyChars: 12345
defaultEngine: browser
machineEngine: google-small
keywordSpotter: false
contextTerms: false
postProcessing:
  provider: login
  login: ut-env
  model: made-up-model
  style: polish
  prompts:
    fix: Made up fix prompt for the update test.
    polish: Made up polish prompt for the update test.
  useConversation: true
  conversationMessages: 5
VY
  cp "$UT_ROOT/home/config/voice.yaml" "$UT_ROOT/voice.before.yaml"
  ut up "$OLD" 06-voice | head -1
  echo "OLD daemon on that voice.yaml: config check ->"; cfy $OLDFY config check | tail -4
  if [ "${UT_VOICE_CONFIRM:-}" = 1 ]; then echo "owner confirms it on the OLD daemon (with the etag it printed):"; ET=$(cfy $OLDFY config confirm voice.yaml | sed -n "s/^etag: //p" | head -1); cfy $OLDFY config confirm voice.yaml --etag "$ET" | tail -3; cfy $OLDFY config check | tail -2; cp "$UT_ROOT/home/config/voice.yaml" "$UT_ROOT/voice.before.yaml"; fi
fi
if [ -n "${UT_PRESTEP:-}" ]; then
  echo "## PRE-STEP (OLD daemon running, only FY_HOME, no FY_URL): fy $UT_PRESTEP"
  cfy $OLDFY $UT_PRESTEP
fi
echo "## UPDATE: stop OLD (SIGTERM), cp -a backup, fyd --check of NEW, start NEW"
ut cycle "$NEW" 10-new 00-old term before-update
if [ -n "${UT_PRESTEP:-}" ]; then echo "## AFTER THE SWAP (NEW daemon): Work/Agenda"; cfy $NEWFY board status; cfy $NEWFY agenda ls; cfy $NEWFY terminal slots; fi
if [ "${UT_VOICE:-}" = 1 ]; then
  echo "## VOICE AFTER THE SWAP (NEW daemon running)"
  if cmp -s "$UT_ROOT/voice.before.yaml" "$UT_ROOT/home/config/voice.yaml"; then echo "voice.yaml: byte for byte the same as before the update"; else echo "voice.yaml CHANGED by the update:"; diff "$UT_ROOT/voice.before.yaml" "$UT_ROOT/home/config/voice.yaml" | head -30; fi
  cfy $NEWFY config check | tail -6
  echo "boot log lines naming voice (NEW):"; grep -ai "voice" "$UT_ROOT"/logs/*10-new* 2>/dev/null | head -8 | cut -c1-300
fi
echo "## DEVICE"; dev check "$NEW" | tail -4; dev check "$OLD" | tail -2
ut down term
ut report "$UT_ROOT/backup-before-update" "${START}Z"
echo "##### RUN $NAME done in $(( $(date +%s) - T0 )) s; evidence in $UT_ROOT (logs/ inv/ backup-before-update/ home/)"
