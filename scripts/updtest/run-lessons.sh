#!/usr/bin/env bash
# run-lessons.sh <oldKey> <newKey> <runName>: lessons.ts (a Global lessons text saved on OLD reaches a NEW ferret once), both builds compiled.
set -u
export UT_SCRIPT=lessons.ts
exec bash "$(dirname "$0")/run-swap.sh" "$1" "$2" "$3"
