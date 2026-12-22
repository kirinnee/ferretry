#!/usr/bin/env bash
# Spike for PR 4237 item 0. Scratch branch test/spike-4237 only: never merged. Shows (a) the compiled fy starts and answers
# through a link whose text is /proc/<pid>/fd/<m> and (b) docker reads config.json through a link to a sealed memfd, by the same route.
set -u
T=$(mktemp -d /tmp/spike4237.XXXX)
mkdir -p "$T/inst"
echo "== compile fy ($(date +%T))"
timeout --kill-after=10 600 bun build packages/cli/bin/fy.ts --compile --outfile "$T/inst/fy" 2>&1 | tail -3
ls -l "$T/inst/fy" || { echo "RESULT compile=FAIL"; exit 0; }
echo "docker: $(command -v docker || echo none)  $(docker --version 2>&1 | head -1)"
timeout 120 bun spike/4237/spike.ts "$T" "$T/inst/fy"
echo "spike exit=$?"
rm -rf "$T"
