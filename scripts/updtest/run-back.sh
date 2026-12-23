#!/usr/bin/env bash
# run-back.sh <oldKey> <newKey> <runName>: back.ts (OLD -> NEW -> OLD on one home), both builds compiled.
set -u
export UT_SCRIPT=back.ts
exec bash "$(dirname "$0")/run-swap.sh" "$1" "$2" "$3"
