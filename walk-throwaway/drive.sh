#!/bin/bash
# drive.sh <case> <ssh port>: from the runner, step by step
set -u; CASE="$1"; PORT="$2"
O="-i $HOME/walk/key -p $PORT -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=5"
R(){ ssh $O root@127.0.0.1 "bash /opt/walk/guest.sh $*"; }; A(){ ssh $O anna@127.0.0.1 "bash /opt/walk/guest.sh $*"; }
wait_ssh(){ for i in $(seq 1 100); do ssh $O root@127.0.0.1 true 2>/dev/null && return 0; sleep 3; done; echo "NO ANSWER from the test computer"; return 1; }
wait_ssh || exit 1; ssh $O root@127.0.0.1 'mkdir -p /opt/walk; command -v cloud-init >/dev/null && cloud-init status --wait' | tail -1
scp -q -i "$HOME/walk/key" -P "$PORT" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null "$HOME"/walk/give/* root@127.0.0.1:/opt/walk/
A who; R root
if [ "$CASE" = rpm ]; then A rpm; RT=/usr/bin/fyw; else ssh $O root@127.0.0.1 'cd /opt/walk && mkdir -p releases/download/v5.0.0 && cp fy_linux_*.tar.gz checksums.txt install.sh releases/download/v5.0.0/ && (command -v python3 >/dev/null || echo "no python3") && systemd-run --unit=walkfiles --collect --working-directory=/opt/walk python3 -m http.server 8099 --bind 127.0.0.1' 2>&1 | tail -1; sleep 2; A line; RT=/home/anna/.local/bin/fyw; fi
R model $RT; A first; A ferret
boot(){ B0=$(ssh $O root@127.0.0.1 cat /proc/sys/kernel/random/boot_id); printf '\n######## REAL RESTART of the computer: %s  [%s]\n' "$1" "$(date -u +%T)"; ssh $O root@127.0.0.1 'systemctl reboot' 2>/dev/null; sleep 12; wait_ssh || return 1; B1=$(ssh $O root@127.0.0.1 cat /proc/sys/kernel/random/boot_id); [ "$B0" != "$B1" ] && echo "proved: another boot id" || echo "NOT RESTARTED"; }
if [ "$CASE" = arm ]; then
  printf '\n######## NO REAL RESTART on this runner. Stand-in 1: a real log-out (no linger), then a new sign-in\n'; sleep 60; R outside; (ssh $O anna@127.0.0.1 'sleep 420' &) ; sleep 5; A wait; A look after-login; A send two
  printf '\n######## Stand-in 2: linger on, then the user manager of anna ends and starts, as at a start of the computer\n'; ssh $O root@127.0.0.1 'loginctl enable-linger anna'; sleep 200; ssh $O root@127.0.0.1 'systemctl restart user@$(id -u anna) || journalctl -u user@$(id -u anna) -n 25 --no-pager'; sleep 60; R outside; A wait; A look after-restart-of-the-user-manager; A send three
else
  sleep 150; boot "without linger" || exit 1; sleep 60; R outside
  echo "--- now anna signs in and stays"; (ssh $O anna@127.0.0.1 'sleep 400' &) ; sleep 5; A wait; A look "after the first restart, anna signed in"; A send two
  echo "--- the line the install told: enable-linger"; ssh $O anna@127.0.0.1 'sudo loginctl enable-linger anna; ls /var/lib/systemd/linger'; sleep 200; boot "with linger" || exit 1; sleep 100; R outside; A wait; A look "after the second restart, nobody had signed in"; A send three
fi
R outside; echo; echo "WALK DONE $CASE"
