#!/bin/bash
# THROWAWAY walk (branch test/shona-ag-arm-1225): the REAL Antigravity install on Linux on ARM with the live preview build. No secret, no sign-in, relay off.
set -u
REL=https://github.com/kirinnee/ferretry/releases/download/v5-preview; SHA=f29213b7e85e88c97ae26f21b8d15e69f3b0abd4
say(){ printf '\n######## %s [%s]\n' "$*" "$(date -u +%T.%N | cut -c1-12)"; }
OUT=$GITHUB_WORKSPACE/out; mkdir -p $OUT "$HOME/walk"; cd "$HOME/walk"
say "THE COMPUTER"; grep -E '^(PRETTY_NAME)=' /etc/os-release; uname -srm; nproc; lscpu | grep -E 'Model name|Vendor|Thread|^CPU\(s\)' ; free -m | sed -n 2p; df -h / | tail -1
say "THE BUILD (the rolling preview)"; curl -fsSL $REL/preview.txt -o preview.txt; cat preview.txt; grep -q "commit=$SHA" preview.txt && echo "SAME COMMIT as the live f29213b7e8" || echo "NOT THE SAME COMMIT: the preview moved"
curl -fsSL $REL/checksums.txt -o checksums.txt; curl -fsSL -o fy.tgz $REL/fy_linux_arm64.tar.gz; want=$(grep fy_linux_arm64.tar.gz checksums.txt | cut -d' ' -f1); got=$(sha256sum fy.tgz | cut -d' ' -f1); [ "$want" = "$got" ] && echo "sha256 of the ARM tarball matches checksums.txt" || { echo "CHECKSUM MISMATCH"; exit 3; }
say "A PERSON anna WITHOUT git, tmux, node, claude"
sudo apt-get remove -y -qq git tmux >/dev/null 2>&1 || true
sudo useradd -m -s /bin/bash anna 2>/dev/null || true; sudo -u anna mkdir -p /home/anna/.local/bin; sudo tar -xzf fy.tgz -C /home/anna/.local/bin; sudo chown -R anna: /home/anna/.local; ls -la /home/anna/.local/bin | head; sudo -u anna /home/anna/.local/bin/fy --version
cat > as.sh <<'A'
#!/bin/bash
cd /home/anna; export HOME=/home/anna PATH=/home/anna/.local/bin:/usr/local/bin:/usr/bin:/bin FY_PORT=24117 LANG=C.UTF-8 FY_MODEL_CATALOG=off FY_LOCAL_MODELS=off FY_RELAY_DIRECTORY_ORIGIN=off FY_UPDATE_CHECK=off; exec "$@"
A
chmod 755 as.sh; sudo cp as.sh /tmp/as.sh; sudo chmod 755 /tmp/as.sh
sudo -u anna setsid /tmp/as.sh fyd > /tmp/fyd.out 2>&1 < /dev/null &
for k in $(seq 1 120); do [ -s /home/anna/.ferretry/state/gate/admin-token ] && curl -s -o /dev/null http://127.0.0.1:24117/ && break; sleep 0.5; done
say "RELAY LINE of the daemon's own log"; grep -iE 'relay' /home/anna/.ferretry/logs/fyd.log | head -2 | cut -c1-300
TOK=$(sudo cat /home/anna/.ferretry/state/gate/admin-token)
say "STEP 1: the real browser (Chrome for ARM through playwright), tick Antigravity, Next"
mkdir -p $HOME/pw && cd $HOME/pw && npm init -y >/dev/null 2>&1 && npm i playwright-core >/dev/null 2>&1 && npx playwright-core install --with-deps chromium 2>&1 | tail -3
cd "$HOME/walk"; LINK=$(sudo -u anna /tmp/as.sh fy pair --no-wait 2>&1 | grep -ao 'https://ferretry-v5[^[:space:]]*#[^[:space:]]*' | head -1); echo "pairing link: $([ -n "$LINK" ] && echo got || echo NONE)"
export LINK OUT PW=$HOME/pw
node "$GITHUB_WORKSPACE/walk-throwaway/ag-page.mjs" 2>&1 | sed -E 's/#v1[^ |]*/#HIDDEN/g'
say "WHAT IS ON DISK NOW"; sudo find /home/anna/.ferretry/state/antigravity -maxdepth 4 | head; B=$(sudo find /home/anna/.ferretry/state/antigravity/downloads -type f -name antigravity | head -1); echo "BIN=$B"; sudo ls -la "$B"; sudo readelf -h "$B" 2>/dev/null | grep -E 'Class|Machine'; sudo readelf -l "$B" 2>/dev/null | grep -A1 -i interp; sudo ldd "$B" 2>&1 | head -12
say "STEP 2: the version check, as the daemon runs it (sealed env), cold and warm; CPU cut with systemd-run"
sudo chmod -R a+rX /home/anna/.ferretry/state/antigravity 2>/dev/null; sudo chmod a+x /home/anna /home/anna/.ferretry /home/anna/.ferretry/state 2>/dev/null
t(){ s=$(date +%s.%N); "$@" >/tmp/o.txt 2>&1; rc=$?; e=$(date +%s.%N); echo "  rc=$rc $(awk "BEGIN{print $e-$s}") s -> $(head -c 40 /tmp/o.txt | tr '\n' ' ')"; }
cold(){ sync; echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null; }
V="env -i HOME=/tmp/x PATH=/usr/bin:/bin $B --version"
echo "warm x2"; t $V; t $V
echo "cold (page cache dropped)"; cold; t $V; t $V
for q in 25% 10% 5% 2%; do echo "cold, CPU $q"; cold; t sudo systemd-run --wait --pipe --collect -q -p CPUQuota=$q -p User=anna $V; done
say "STEP 3: the real cold start of the whole thing with CPU 10% (page cache dropped), bytes read"
cold; sudo systemd-run --wait --pipe --collect -q -p IOAccounting=yes -p User=anna sh -c "env -i HOME=/tmp/x $B --version; cg=\$(cut -d: -f3 /proc/self/cgroup); cat /sys/fs/cgroup\$cg/io.stat 2>&1 | head -3"
say "THE DAEMON LOG, last lines about it"; grep -iE 'antigravity|agy|pinned|install' /home/anna/.ferretry/logs/fyd.log | tail -8 | cut -c1-300
echo ARM-WALK-END
