#!/bin/sh
# TEST-ONLY wrapper (kaiya): hands the stand-in to bun. The program lives where run-standin.sh copies it.
case "${1:-}" in --version | -v) echo "2.1.0 (Claude Code)"; exit 0 ;; esac
for b in /nix/store/*-bun-1.4.4/bin/bun /usr/local/bin/bun "${HOME}/.bun/bin/bun"; do
  [ -x "${b}" ] && exec "${b}" /tmp/kaiya-standin/fake-claude.ts "$@"
done
echo "no bun found for the stand-in" >&2
exit 1
