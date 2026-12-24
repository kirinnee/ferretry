#!/usr/bin/env bash
# run-w4804.sh <cbin folder> <run name> <tree key>: the PR 4804 walk INSIDE a private network space of this user (no container). Made-up values only.
set -u
CB=$1; NAME=$2; KEY=$3
HERE=$(cd "$(dirname "$0")" && pwd)
export UT_TREES=${UT_TREES:-/home/kirin/updtest} UT_TREE_KEY=$KEY UT_FAKE_FROM=$KEY
export UT_ROOT=$UT_TREES/runs/$NAME UT_PORT=${UT_PORT:-7611} UT_CBIN=$CB UT_TERM=xterm-256color UT_SH=bash
[ -e "$UT_ROOT" ] && { echo "run folder exists"; exit 2; }
mkdir -p "$UT_ROOT"; exec > >(tee "$UT_ROOT/report.txt") 2>&1
[ -x "$CB/fyd" ] || { echo "no build in $CB"; exit 3; }
echo "##### W4804 $NAME build=$(cat $CB/BUILT-FROM-SHA 2>/dev/null) fyd=$(sha256sum $CB/fyd | cut -c1-12) port=$UT_PORT"
# the made-up CA and one certificate for the two names
cd "$UT_ROOT"
openssl req -x509 -newkey rsa:2048 -nodes -keyout ca-key.pem -out ca.pem -days 2 -subj "/CN=made-up-ca" 2>&1 | tail -1
openssl req -newkey rsa:2048 -nodes -keyout company-key.pem -out company.csr -subj "/CN=api.anthropic.com" 2>&1 | tail -1
printf "subjectAltName=DNS:api.anthropic.com,DNS:chatgpt.com\n" > san.ext
openssl x509 -req -in company.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -out company-cert.pem -days 2 -extfile san.ext 2>&1 | tail -1
printf "127.0.0.1 localhost api.anthropic.com chatgpt.com\n" > hosts
export UT_EXTRA_CA="$UT_ROOT/ca.pem"
cd "$UT_TREES/wt-$KEY" || exit 4
unshare -Urnm bash -c '
  ip link set lo up
  mount --bind "$UT_ROOT/hosts" /etc/hosts
  echo "in the space: $(getent hosts api.anthropic.com | head -1)"
  direnv exec . bun "$0/company.ts" > "$UT_ROOT/company.out" 2>&1 &
  CPID=$!
  sleep 2; cat "$UT_ROOT/company.out"
  timeout 3000 direnv exec . bun "$0/${UT_WALK:-w4804}.ts" 2>&1 | grep -a --line-buffered -v "^direnv"
  kill -TERM $CPID 2>/dev/null
' "$HERE"
echo "exit $?"; bash "$HERE/reap.sh" "$UT_ROOT" 2>&1 | tail -5
