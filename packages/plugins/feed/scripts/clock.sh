#!/usr/bin/env bash
set -euo pipefail

# THE MODEL FEED'S HOURLY CLOCK (docs/model-catalog.md § The signed model feed). GitHub fires a `schedule` only from the
# DEFAULT branch's copy of a workflow, and the feed lives on a branch that is not the default one. So the feed keeps its
# own time: every run's `clock` job waits on the environment `model-feed-clock`, whose WAIT TIMER (60 minutes, set by
# scripts/local/bootstrap-model-feed.sh) holds the job without a runner and without billed minutes, and then dispatches the
# next run of the same workflow on the same branch. A `workflow_dispatch` sent with the run's own GITHUB_TOKEN starts a
# new run (GitHub's documented exception to "a GITHUB_TOKEN event starts no run").
#
#   clock.sh start <event>   for the run's first job: prints `run=true` or `run=false` (for GITHUB_OUTPUT)
#   clock.sh rearm           for the clock job, after its wait: dispatches the next run, or says why it does not
#
# Both read GH_REPO, RUN_ID, REF_NAME, WORKFLOW and FEED_ORIGIN from the environment, and `gh` reads GH_TOKEN. It holds no
# secret: the token it uses can dispatch and read workflow runs of this repository and nothing else.
#
# WHY A CHAIN CANNOT RUN AWAY OR DIE QUIETLY
#   - Nothing runs by itself before set-up: a `push` starts a run only when a feed is already live, and a run re-arms only
#     while one is. So the hours between the key being set and the first publish are not a row of red runs.
#   - Two clocks become one: a clock that finds ANOTHER run of this workflow still waiting on its timer stops, and that
#     other one carries on. (A manual run, or a revive racing a re-arm, briefly makes two.)
#   - A clock that cannot re-arm fails its run, so the stop is red and visible; the next push to the branch revives it
#     (`start` on a push: a live feed and no waiting clock).
#   - A FLOOR, so a lost wait timer cannot become a run a minute (~1,400 a day): the 60 minutes live only in the
#     environment's setting, which can be edited away, lost when the environment is re-made, or switched off when a Free
#     plan repository goes private. A clock whose run started under MIN_WAIT_MINUTES ago fails red instead of dispatching.
#   - Two chains cannot lock in step: a clock also stops when another dispatched run of this workflow was CREATED in the last
#     DEDUPE_MINUTES (two clocks that end within seconds of each other would otherwise each see no other one waiting).

mode="${1:-}"
: "${GH_REPO:?GH_REPO is required (owner/name)}"
: "${RUN_ID:?RUN_ID is required (the id of this run)}"
: "${WORKFLOW:?WORKFLOW is required (the workflow file name)}"
: "${FEED_ORIGIN:?FEED_ORIGIN is required}"

# The clock's wait timer is 60 minutes; under this many since the run started means it is gone.
MIN_WAIT_MINUTES=50
# A dispatched run created this recently is another chain's next link.
DEDUPE_MINUTES=5

# Whether a signed feed is live at the origin: the sign that set-up has published at least once.
feed_is_live() {
  local status
  status="$(curl --silent --show-error --max-time 30 --retry 2 --output /dev/null --write-out '%{http_code}' \
    "${FEED_ORIGIN}/feed.json")" || status="unreachable"
  [[ ${status} == 200 ]]
}

# How many OTHER runs of this workflow are waiting on a protection rule: each is a clock counting down.
other_waiting_clocks() {
  gh api "repos/${GH_REPO}/actions/workflows/${WORKFLOW}/runs?status=waiting&per_page=50" \
    --jq "[.workflow_runs[] | select(.id != ${RUN_ID})] | length"
}

case "${mode}" in
start)
  event="${2:-}"
  if [[ ${event} == workflow_dispatch ]]; then
    echo "ℹ️  a dispatched run: by hand, by set-up or by the previous run's clock" >&2
    echo "run=true"
  elif ! feed_is_live; then
    echo "ℹ️  no feed is live at ${FEED_ORIGIN} yet, so set-up has not published; a push starts nothing (scripts/local/bootstrap-model-feed.sh)" >&2
    echo "run=false"
  elif [[ "$(other_waiting_clocks)" != 0 ]]; then
    echo "ℹ️  the hourly clock is running; this push changes nothing" >&2
    echo "run=false"
  else
    echo "🔁 a feed is live but no clock is waiting: this push starts the hourly clock again" >&2
    echo "run=true"
  fi
  ;;
rearm)
  : "${REF_NAME:?REF_NAME is required (the branch to dispatch on)}"
  started="$(gh api "repos/${GH_REPO}/actions/runs/${RUN_ID}" --jq .run_started_at)"
  started_s="$(date -u -d "${started}" +%s 2>/dev/null)" || {
    echo "❌ could not read when this run started ('${started}'); not dispatching without the floor" >&2
    exit 1
  }
  waited=$(($(date -u +%s) - started_s))
  if ((waited < MIN_WAIT_MINUTES * 60)); then
    echo "❌ the wait timer is missing: this run started $((waited / 60)) min ago, under the ${MIN_WAIT_MINUTES}-minute floor, so the clock refuses to dispatch (a run a minute otherwise). Restore the 60-minute wait timer on the model-feed-clock environment (scripts/local/bootstrap-model-feed.sh), then run the workflow by hand." >&2
    exit 1
  fi
  if ! feed_is_live; then
    echo "::warning::no feed is live at ${FEED_ORIGIN}, so the clock stops here; this run's sign or deploy job says why. A push to ${REF_NAME} or a run by hand starts it again once a feed is live."
    exit 0
  fi
  if [[ "$(other_waiting_clocks)" != 0 ]]; then
    echo "ℹ️  another run's clock is already waiting; this clock stops so only one keeps time" >&2
    exit 0
  fi
  since="$(date -u -d "-${DEDUPE_MINUTES} minutes" +%Y-%m-%dT%H:%M:%SZ)"
  recent="$(gh api "repos/${GH_REPO}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&created=%3E%3D${since}&per_page=50" \
    --jq "[.workflow_runs[] | select(.id != ${RUN_ID})] | length")"
  if [[ ${recent} != 0 ]]; then
    echo "ℹ️  another dispatched run was created in the last ${DEDUPE_MINUTES} minutes (another chain's next link, or a run by hand); this clock stops so only one keeps time" >&2
    exit 0
  fi
  for attempt in 1 2 3; do
    if gh workflow run "${WORKFLOW}" --repo "${GH_REPO}" --ref "${REF_NAME}"; then
      echo "⏰ the next run is dispatched on ${REF_NAME}" >&2
      exit 0
    fi
    echo "⚠️  dispatch attempt ${attempt} failed" >&2
    sleep $((attempt * 10))
  done
  echo "❌ the clock could not dispatch the next run; the hourly feed has stopped until the next push to ${REF_NAME} or a run by hand" >&2
  exit 1
  ;;
*)
  echo "❌ usage: clock.sh start <event> | clock.sh rearm" >&2
  exit 64
  ;;
esac
