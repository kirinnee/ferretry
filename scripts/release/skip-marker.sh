#!/usr/bin/env bash
set -euo pipefail

# Reads a commit message on stdin. Exit 0 and the marker on stdout when GitHub would start NO workflow for a push (a tag's too)
# whose newest commit carries this message; exit 1 when there is none. The markers are GitHub's own list:
# https://docs.github.com/en/actions/how-tos/manage-workflow-runs/skip-workflow-runs
grep -ioE -m1 '\[(skip ci|ci skip|no ci|skip actions|actions skip)\]|^skip-checks: *true[[:space:]]*$'
