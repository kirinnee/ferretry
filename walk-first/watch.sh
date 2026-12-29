# The kernel's own count of voice's group, five times a second; a line at each new highest and at each new group.
top=0; id=""
while :; do
  for v in $(find "/sys/fs/cgroup/user.slice" -maxdepth 6 -type d -name '*fleet-voice.slice' 2>/dev/null); do
    now=$(stat -c %i "$v" 2>/dev/null); [ "$now" != "$id" ] && { id=$now; top=0; echo "CAP $(date +%T) a new group $(basename "$v") edge $(($(cat "$v/memory.max" 2>/dev/null | tr -dc 0-9 || echo 0) / 1048576)) MiB"; }
    c=$(cat "$v/memory.current" 2>/dev/null || echo 0); p=$(cat "$v/memory.peak" 2>/dev/null || echo 0); c=$((c / 1048576)); p=$((p / 1048576))
    if [ $p -ge $((top + 40)) ]; then top=$p; echo "CAP $(date +%T) now $c highest $p MiB, own $(($(awk '$1=="anon"{print $2}' "$v/memory.stat") / 1048576)) files $(($(awk '$1=="file"{print $2}' "$v/memory.stat") / 1048576)), ended by the kernel $(awk '$1=="oom_kill"{print $2}' "$v/memory.events")"; fi
  done; sleep 0.2
done
