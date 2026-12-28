#!/bin/bash
# One try on a throwaway GitHub computer: a real daemon, made-up ferrets that eat memory. No account, no key.
set +e
say() { echo "WALK $*"; }
now() { cut -d' ' -f1 /proc/uptime; }
num() { cat "/proc/$1/oom_score_adj" 2>/dev/null || echo gone; }
main() { systemctl --user show -p MainPID --value fyd; }
starts() { systemctl --user show -p NRestarts --value fyd; }
token() { cat "$(find ~/.ferretry -maxdepth 4 -name 'admin-token*' | head -1)"; }
ask() { curl -sS --max-time 60 -X "$1" -H "Authorization: Bearer $(token)" -H 'content-type: application/json' -H "x-fy-request-id: $(cat /proc/sys/kernel/random/uuid)" ${3:+-d "$3"} "http://127.0.0.1:7457$2" 2>&1; }
server() { pgrep -x 'tmux: server' | head -1; }

unit() {
  say "unit $1: $(grep -E '^(OOMPolicy|ManagedOOM|Restart)=' ~/.config/systemd/user/fyd.service | tr '\n' ' ') | in effect: $(systemctl --user show fyd -p OOMPolicy -p ManagedOOMPreference | tr '\n' ' ')"
  say "unit $1: my own line in the unit: $(grep -c 'made-by-hand' ~/.config/systemd/user/fyd.service), my drop-in in effect: $(systemctl --user show fyd -p Nice --value)"
}
# What the daemon itself says about where the terminal server stands.
placed() {
  (journalctl --user -u fyd --no-pager -o cat; cat ~/.ferretry/logs/* 2>/dev/null) | grep -iE "terminal server" | cut -c1-260 | sort -u | tail -4 | sed "s/^/WALK   server $1: /"
  say "server $1: bus of the daemon: $(systemctl --user show-environment | grep -c DBUS_SESSION_BUS_ADDRESS) in the manager, socket $([ -S /run/user/$(id -u)/bus ] && echo there || echo missing)"
}
numbers() {
  local s; s=$(server); s=${s:-999999999}
  say "numbers $1: daemon $(num "$(main)") ($(awk '/VmRSS/{print int($2/1024)}' /proc/$(main)/status) MB), terminal server $(num "$s"), panes: $(pgrep -P "$s" | while read -r p; do echo -n "$(cat /proc/$p/comm):$(num $p) "; done)"
  say "groups $1: terminal server in $(sed 's#.*/##' /proc/$s/cgroup 2>/dev/null) ($(systemctl --user show -p OOMPolicy --value "$(sed 's#.*/##' /proc/$s/cgroup 2>/dev/null)" 2>/dev/null)), panes in $(pgrep -P "$s" | while read -r p; do sed 's#.*/##' /proc/$p/cgroup; done | sort | uniq -c | head -7 | tr '\n' ';'), first of them says $(p=$(pgrep -P "$s" | head -1); systemctl --user show -p OOMPolicy --value "$(sed 's#.*/##' /proc/$p/cgroup 2>/dev/null)" 2>/dev/null)"
  say "numbers $1: other children of the daemon: $(pgrep -P "$(main)" | while read -r p; do echo -n "$(tr '\0' ' ' </proc/$p/cmdline | cut -c1-40):$(num $p) | "; done)"
}
# Asks the daemon ten times a second for as long as the file is there; the longest silence is what a person feels.
beats() { rm -f /tmp/beats; while [ -e /tmp/beating ]; do curl -s -o /dev/null --max-time 1 http://127.0.0.1:7457/ && now >>/tmp/beats; sleep 0.1; done; }
begin() { touch /tmp/beating; (beats) & sleep 1; T0=$(date '+%Y-%m-%d %H:%M:%S'); P0=$(main); R0=$(starts); S0=$(server); N0=$(pgrep -P "${S0:-999999999}" | wc -l); sleep 2; }
end() {
  sleep 6; rm -f /tmp/beating; sleep 1.5
  local kills; kills=$(sudo journalctl -k --since "$T0" --no-pager | grep -E 'Killed process')
  say "RESULT $1: daemon $([ "$P0" = "$(main)" ] && echo 'THE SAME' || echo 'ANOTHER ONE'), started again $(( $(starts) - R0 )) times, longest silence $(awk 'NR>1&&$1-p>m{m=$1-p}{p=$1}END{printf "%.1f",m}' /tmp/beats) s, terminal server $([ "$S0" = "$(server)" ] && echo 'the same' || echo "ANOTHER ($S0 -> $(server))"), unit $(systemctl --user is-active fyd), ferrets still in their panes $(s=$(server); pgrep -P "${s:-999999999}" | wc -l) (before: $N0)"
  say "RESULT $1: ended by the kernel: $(echo "$kills" | sed -E 's/.*process [0-9]+ \(([^)]*)\).*oom_score_adj:(-?[0-9]+).*/\1 at \2/' | sort | uniq -c | tr '\n' ',')"
  journalctl --user --since "$T0" --no-pager -o cat | grep -E 'scope: (A process|Failed)' | sort | uniq -c | head -6 | sed 's/^/WALK   groups: /'
  journalctl --user -u fyd --since "$T0" --no-pager -o cat | grep -iE 'oom|out of memory|result|Failed|restart' | head -3 | sed 's/^/WALK   journal: /'
}

cases() {
  [ "$(systemctl --user is-active fyd)" = active ] || { say "WRONG: no daemon, nothing to measure"; exit 1; }
  numbers "$1"
  placed "$1"
  # 0. The daemon is ended once on purpose: do the ferrets live on?
  begin; kill -9 "$P0"; sleep 12; end "$1, the daemon is ended on purpose"
  # 1. A helper in the daemon's own group (as the agents' Chrome and speech are) eats all memory.
  begin
  cp "$(command -v perl)" /tmp/helper
  ( G=$(systemctl --user show -p ControlGroup --value fyd); ME=$BASHPID; echo "$ME" | sudo tee "/sys/fs/cgroup$G/cgroup.procs" >/dev/null; grep -q fyd.service /proc/$BASHPID/cgroup || { say "WRONG: the helper is not in the daemon group"; exit 1; }; echo 1000 >/proc/$BASHPID/oom_score_adj; exec /tmp/helper -e '$|=1; my @x; while(1){ push @x, "d" x (64<<20); select undef,undef,undef,0.05 }' ) &
  H=$!; for i in $(seq 1 60); do kill -0 $H 2>/dev/null || break; sleep 1; done
  end "$1, a helper of the daemon eats the memory"
  # 2. Six ferrets start many small programs, each smaller than the daemon, limits switched off.
  flood "$1, six ferrets with many small programs"
  numbers "$1 after"
}
flood() { begin; touch /tmp/eat; sleep 45; rm -f /tmp/eat; end "$1"; say "ferrets after it: $(ask GET /v1/ferrets | jq -r '[(if type=="array" then .[] else (.ferrets//.items//[])[] end)|.state]|join(" ")')"; }

# The server of all ferrets born under THIS program (the one before was born under the program before the update).
newborn() {
  systemctl --user is-active fyd; pkill -x 'tmux: server'; sleep 3; six; numbers "AFTER, a new server"; placed "AFTER, a new server"
  flood "AFTER, a new server, limits off, six ferrets with many small programs"; numbers "AFTER, a new server, after it"
}
# The same with limits on, and one test in one ferret.
limited() {
  [ "$1" = AFTER ] && { pkill -x 'tmux: server'; sleep 3; }
  onetest "$1"
}

yes_cfg() { local i; for i in 1 2 3; do ask GET /v1/config/status | jq -c '.pending[]? | {path,etag}' | while read -r c; do ask POST /v1/config/confirm "$c" >/dev/null; done; sleep 1; done; }
# Many starts with limits on: in which group does a program of the ferret stand, from its first instant on?
starts() {
  cd ~/work; pkill -x 'tmux: server'; sleep 3
  printf 'perFerret:\n  memoryHigh: 400M\n  memoryMax: 400M\n' >~/.ferretry/config/limits.yaml; sleep 8; yes_cfg
  systemctl --user restart fyd; for n in $(seq 1 40); do ask GET /v1/runtimes | jq -e .runtimes >/dev/null 2>&1 && break; sleep 1; done; sleep 5; yes_cfg; sleep 5
  say "files: $(fy config check 2>&1 | tail -1)"; say "tmux $(tmux -V), swap $(free -m | awk '/Swap/{print $2}') MB"
  local r i n; r=$(ask GET /v1/runtimes | jq -r '.runtimes[0].name'); mkdir -p /tmp/notes; T0=$(date '+%Y-%m-%d %H:%M:%S')
  for n in $(seq 1 40); do
    [ "$n" = 21 ] && { for c in 1 2 3 4 5 6 7 8; do (timeout 200 sh -c 'while :; do :; done') & done; say "from here on eight programs keep the processor busy"; }
    i=$(ask POST /v1/ferrets "$(jq -nc --arg f "$HOME/work" --arg r "$r" '{folder:$f,harness:"claude-code",mode:"interactive",runtime:$r,prompt:"hello"}')" | jq -r .id); echo "$n $i" >>/tmp/started
    sleep 4
  done
  sleep 25; for f in /tmp/notes/*; do echo "WALK note $(tr '\n' ' ' <$f)"; done
  say "notes: $(ls /tmp/notes | wc -l) of 40, ended with 137: $(grep -l 'ended 137' /tmp/notes/* | wc -l), with 0: $(grep -l 'ended 0' /tmp/notes/* | wc -l)"
  say "stood outside when it ate: $(grep -l '+5 me tmux-spawn' /tmp/notes/* 2>/dev/null | wc -l), pane first outside: $(grep -l 'at first: tmux-spawn' /tmp/notes/* | wc -l)"; say "page says: $(ask GET /v1/cgroups/config | jq -c '.warnings')"
  (journalctl --user -u fyd --since "$T0" --no-pager -o cat; cat ~/.ferretry/logs/* 2>/dev/null) | grep -iE 'out of its group|put back in|stayed in the old|stray|where the pane|could not be limited|limits' | cut -c1-300 | sort -u | head -30 | sed 's/^/WALK   said: /'
}
# 3. Limits on, one ferret, one test in it that wants more than the ferret may have: does the ferret live on?
onetest() {
  cd ~/work; printf 'perFerret:\n  memoryHigh: 400M\n  memoryMax: 400M\n' >~/.ferretry/config/limits.yaml; sleep 8
  yes_cfg
  systemctl --user restart fyd; for n in $(seq 1 40); do ask GET /v1/runtimes | jq -e .runtimes >/dev/null 2>&1 && break; sleep 1; done; sleep 5; yes_cfg; sleep 5
  say "files: $(fy config check 2>&1 | tail -3 | tr '\n' '|')"
  say "limits now: $(fy daemon status 2>&1 | grep -i -A3 limits | tr '\n' '|' | cut -c1-300)"; ask GET /v1/config/status | jq -c '.pending, .problems' | cut -c1-300 | sed 's/^/WALK   files: /'
  rm -f /tmp/one-said; touch /tmp/eat-one
  local r i; r=$(ask GET /v1/runtimes | jq -r '.runtimes[0].name')
  i=$(ask POST /v1/ferrets "$(jq -nc --arg f "$HOME/work" --arg r "$r" '{folder:$f,harness:"claude-code",mode:"interactive",runtime:$r,prompt:"hello"}')" | jq -r .id); sleep 35
  say "RESULT $1, one test in a ferret eats past the ferret's own limit: the ferret itself says \"$(cat /tmp/one-said 2>/dev/null || echo 'nothing, it was ended with its test')\", its state now: $(ask GET "/v1/ferrets/$i" | jq -c '{state,cause}')"
  say "the memory limit of that ferret's group: $(systemctl --user show -p MemoryMax -p OOMPolicy "$(systemctl --user list-units --no-legend 'ferretry-agent-*' | tail -1 | awk '{print $1}')" | tr '\n' ' '), and of its slice: $(systemctl --user show -p MemoryMax "$(systemctl --user list-units --type=slice --no-legend 'ferretry_fleet-*' | tail -1 | awk '{print $1}')")"
  say "its first program and what stood before it: $(systemctl --user list-units --no-legend 'ferretry-agent-*' | tail -1 | awk '{print $1}'); choom in the pane's start: $(tmux -S "$(find ~/.ferretry -name '*.sock' -path '*tmux*' 2>/dev/null | head -1)" list-panes -a -F '#{pane_start_command}' 2>/dev/null | grep -o 'choom -n [0-9]*' | sort | uniq -c | tr '\n' ';')"
  say "$(systemctl --user list-units --all --no-legend 'ferretry-agent-*' | head -3 | awk '{print $1,$3,$4}' | tr '\n' ';') OOMPolicy there: $(systemctl --user show -p OOMPolicy --value "$(systemctl --user list-units --no-legend 'ferretry-agent-*' | tail -1 | awk '{print $1}')")"
  systemctl --user stop 'ferretry-agent-*' 2>/dev/null; six; numbers "$1, limits on"; flood "$1, limits on (400 MB a ferret), six ferrets with many small programs"; numbers "$1, limits on, after it"
  i=$(ask POST /v1/ferrets "$(jq -nc --arg f "$HOME/work" --arg r "$r" '{folder:$f,harness:"claude-code",mode:"interactive",runtime:$r,prompt:"hello"}')" | jq -r .id); sleep 20
  say "RESULT $1, limits on, a ferret started after all this: $(ask GET "/v1/ferrets/$i" | jq -c '{state,cause}'), its groups: $(systemctl --user list-units --no-legend 'ferretry-agent-*' | wc -l) in all"
  printf 'enabled: false\n' >~/.ferretry/config/limits.yaml; sleep 5
  ask GET /v1/config/status | jq -c '.pending[]? | {path,etag}' | while read -r c; do ask POST /v1/config/confirm "$c" >/dev/null; done
}

ferrets() {
  mkdir -p ~/work && cd ~/work && git init -q . && git -c user.email=a@example.test -c user.name=a commit -q --allow-empty -m init
  printf 'enabled: false\n' >~/.ferretry/config/limits.yaml; sleep 5
  ask GET /v1/config/status | jq -c '.pending[]? | {path,etag}' | while read -r c; do ask POST /v1/config/confirm "$c" >/dev/null; done
  fy runtime link claude 2>&1 | tail -2; sleep 3
  R=$(ask GET /v1/runtimes | jq -r '.runtimes[0].name'); say "runtime $R, limits: $(fy daemon status 2>&1 | grep -i limits)"
  six
}

# Six ferrets, in their panes.
six() {
  cd ~/work; R=$(ask GET /v1/runtimes | jq -r '.runtimes[0].name'); : >/tmp/ids
  for i in 1 2 3 4 5 6; do
    ask POST /v1/ferrets "$(jq -nc --arg f "$HOME/work" --arg r "$R" '{folder:$f,harness:"claude-code",mode:"interactive",runtime:$r,prompt:"hello"}')" | jq -r '.id // .' | head -c 300 >>/tmp/ids; echo >>/tmp/ids; sleep 2
  done
  sleep 15; say "started: $(sort -u /tmp/ids | tr '\n' ' ' | cut -c1-900)"; say "ferrets: $(ask GET /v1/ferrets | jq -r '[(if type=="array" then .[] else (.ferrets//.items//[])[] end)|.state]|join(" ")')"
  [ -n "$(server)" ] || { say "WRONG: no ferret started"; exit 1; }
}

"$@"
