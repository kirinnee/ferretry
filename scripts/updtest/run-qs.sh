#!/usr/bin/env bash
# run-qs.sh <oldKey> <newKey> <runName>: qs.ts (three queued messages of a working ferret over a daemon swap), both builds compiled.
set -u
OLD=$1; NEW=$2; NAME=$3
export UT_SCRIPT=qs.ts
exec bash "$(dirname "$0")/run-swap.sh" "$OLD" "$NEW" "$NAME"
