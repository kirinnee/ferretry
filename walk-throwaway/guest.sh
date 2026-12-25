#!/bin/bash
# guest.sh <stage> [args]: runs INSIDE the test computer. Made-up model, made-up user, relay off.
set -u
export PATH="$HOME/.local/bin:$PATH"; F="$HOME/.ferretry"
say(){ printf '\n######## %s  [%s, up %ss, boot %s]\n' "$*" "$(date -u +%T)" "$(cut -d. -f1 /proc/uptime)" "$(cut -c1-8 /proc/sys/kernel/random/boot_id)"; }
run(){ printf '\n$ %s\n' "$*"; timeout "${T:-240}" bash -c "$*" 2>&1 | sed -E 's/#v1;[^ ]*/#.../g'; printf '[exit %s]\n' "${PIPESTATUS[0]}"; }
ids(){ fy ps --all --json 2>/dev/null | grep -oE 'my[0-9a-z]+-[0-9a-f]{8}' | sort -u; }
state(){ fy ps --all 2>&1 | awk -v a="$1" '$2==a{print $3}'; }
words(){ for w in one two three four; do printf '%s=%s ' "$w" "$(grep -rhF "word-$w" "$F/state/claude-code" --include=*.jsonl 2>/dev/null | grep -c '"type":"user"')"; done; echo; }
case "$1" in
who) say "THE COMPUTER"; grep -E '^(PRETTY_NAME|VERSION_ID)=' /etc/os-release; uname -srm; (getenforce 2>/dev/null || true); for p in git tmux curl node; do echo "$p: $(command -v $p || echo none)"; done; systemd-detect-virt || true;;
root) # as root: the made-up model answers for the providers' names, the relay's name has nobody behind it
  if [ -d /etc/pki/ca-trust/source/anchors ]; then cp /opt/walk/ca.pem /etc/pki/ca-trust/source/anchors/walk.pem; update-ca-trust; else cp /opt/walk/ca.pem /usr/local/share/ca-certificates/walk.crt; update-ca-certificates >/dev/null 2>&1; fi
  grep -q walk-names /etc/hosts || printf '127.0.0.1 api.deepseek.com api.anthropic.com api.openai.com # walk-names\n127.0.0.2 ferretry-hosted-relay.kirinnee97.workers.dev\n' >> /etc/hosts
  mkdir -p /etc/environment.d; printf 'FY_RELAY_DIRECTORY_ORIGIN=off\nNODE_EXTRA_CA_CERTS=/opt/walk/ca.pem\n' | tee /etc/environment.d/90-walk.conf >> /etc/environment; chmod -R a+rX /opt/walk; cat /etc/hosts | tail -2;;
model) # as root: the made-up model as a service of the computer, so that it is there after a restart; $2 = a compiled program that carries the runtime
  install -m 755 "$2" /usr/local/bin/walk-runtime; (restorecon /usr/local/bin/walk-runtime 2>/dev/null || true)
  printf '[Unit]\nAfter=network.target\n[Service]\nEnvironment=BUN_BE_BUN=1\nExecStart=/usr/local/bin/walk-runtime /opt/walk/model.ts\nRestart=always\n[Install]\nWantedBy=multi-user.target\n' > /etc/systemd/system/walkmodel.service
  systemctl daemon-reload; systemctl enable --now walkmodel 2>&1 | tail -1; sleep 3; systemctl is-active walkmodel; curl -s -o /dev/null -w 'made-up model answers %{http_code}\n' https://api.deepseek.com/log;;
rpm) say "INSTALL THE RPM"; run 'sudo dnf install -y /opt/walk/*.rpm'; run 'rpm -q fy; rpm -q --requires fy | grep -v rpmlib; echo "recommends:"; rpm -q --recommends fy; rpm -ql fy'
  P="$(rpm -q --qf '%{PACKAGER}' fy)"; if printf '%s' "$P" | grep -qE '^[^<>@]+ <[^<>@ ]+@[^<>@ ]+>$'; then echo "maintainer line: only a name and an address (not printed)"; else echo "maintainer line: HAS MORE THAN A NAME AND AN ADDRESS (not printed), length ${#P}"; fi
  for p in git tmux; do echo "$p: $(command -v $p || echo none)"; done;;
line) say "INSTALL BY THE PUBLIC LINE (its files served from this run)"; run 'curl -fsSL http://127.0.0.1:8099/install.sh | FY_INSTALL_RELEASES_URL=http://127.0.0.1:8099/releases VERSION=v5.0.0 FY_INSTALL_YES=1 bash'
  for p in git tmux; do echo "$p: $(command -v $p || echo none)"; done;;
first) say "FIRST START"; run 'fy --version'; run 'fy daemon status'; pgrep -u "$(id -u)" -x fyd >/dev/null || run 'fy daemon install'; for i in $(seq 1 30); do fy daemon status 2>&1 | grep -q running && break; sleep 2; done
  printf 'relay:\n  - source: discovery\n    enabled: false\ntunnel:\n  enabled: false\nwebrtc:\n  enabled: false\n' > "$F/config/connections.yaml"; sleep 4
  run 'fy daemon status'; run 'fyd --check 2>&1 | head -60'; echo "relay dial lines: $(grep -c 'dialling the relay' "$F/logs/fyd.log")"
  printf 'enabled: true\nlayers:\n  jev: false\n  llm: false\nmayActAlone:\n  closeLeftovers: false\n  cleanUpWorktrees: false\n' > "$F/config/warden.yaml"; sleep 3
  printf made-up-walk-key-1 | fy secret set DEEPSEEK_API_KEY 2>&1 | tail -1; run "fy login add deepseek --preset deepseek --id deepseek --env 'ANTHROPIC_AUTH_TOKEN=\${secret:DEEPSEEK_API_KEY}' -y"; run 'fy machine install claude-code -y'; run 'fy runtimes'; run 'fy config check';;
ferret) say "ONE FERRET"; mkdir -p ~/work/shop; cd ~/work/shop; run 'fy project add ~/work/shop'; run 'fy new --runtime deepseek --name "Walker" "Say hello, then wait."'; sleep 20; I="$(ids | head -1)"; echo "$I" > ~/ferret; run "fy send $I 'word-one'"; sleep 12; run 'fy ps --all'; echo "own words: $(words)"; C="$(pgrep -u "$(id -u)" -f 'package/claude' | head -1)"; echo "Claude runs: $(readlink "/proc/$C/exe" | grep -oE 'claude-code/.*')"; file -L "/proc/$C/exe" 2>/dev/null | grep -oE 'ELF[^,]*,[^,]*'
  run 'fy terminal --help | head -4'; run 'fy doctor 2>&1 | head -40';;
look) say "LOOK: $2"; I="$(cat ~/ferret)"; run 'fy daemon status'; run 'fy ps --all'; echo "ferret: $(state "$I"), own words: $(words)"; tail -3 "$F/state/ferrets/$I/causes.jsonl" 2>/dev/null | cut -c1-300; grep -iE '"level":"error"' "$F/logs/fyd.log" | tail -3 | cut -c1-300; echo "relay dial lines: $(grep -c 'dialling the relay' "$F/logs/fyd.log")";;
wait) I="$(cat ~/ferret)"; for i in $(seq 1 60); do s="$(state "$I")"; case "$s" in idle|running|working) echo "ferret is back ($s) at uptime $(cut -d. -f1 /proc/uptime)s"; exit 0;; esac; sleep 5; done; echo "ferret NOT back after 300 s: $(state "$I")"; run 'fy agenda open | head -20'; exit 0;;
send) I="$(cat ~/ferret)"; run "fy send $I 'word-$2'"; sleep 15; echo "own words after it: $(words)"; run "fy queue $I | tail -4";;
outside) # as root, nobody signed in: only looks
  say "FROM OUTSIDE, as root"; echo "sessions: $(loginctl list-sessions --no-legend 2>/dev/null | awk '{print $3}' | sort | uniq -c | tr '\n' ' ')"; echo "linger: $(ls /var/lib/systemd/linger 2>/dev/null | tr '\n' ' ')"; ps -u anna -o pid=,etimes=,comm= 2>/dev/null | head -20 || true; echo "(end of anna's processes)";;
esac
exit 0
