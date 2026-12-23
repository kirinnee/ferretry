#!/usr/bin/env bash
# run-glm.sh <oldKey> <newKey> <runName>: glm.ts (GLM model list and slot values: made by OLD, after the swap, and made NEW).
set -u
export UT_SCRIPT=glm.ts
exec bash "$(dirname "$0")/run-swap.sh" "$1" "$2" "$3"
