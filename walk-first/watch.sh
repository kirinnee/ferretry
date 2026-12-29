# What the kernel charges voice's group, five times a second: a line at each new highest since the group was last nearly empty.
top=0; id=""; low=1
num() { x=$(tr -dc 0-9 <"$1" 2>/dev/null); echo $((${x:-0} / 1048576)); }
of() { x=$(awk -v k="$1" '$1==k{print $2}' "$2" 2>/dev/null); echo "${x:-0}"; }
while :; do
  for v in $(find "${CAP_ROOT:-/sys/fs/cgroup/user.slice}" -maxdepth 6 -type d -name '*fleet-voice.slice' 2>/dev/null); do
    now=$(stat -c %i "$v" 2>/dev/null); if [ "$now" != "$id" ]; then id=$now; top=0; echo "CAP $(date +%T) a new group, edge $(num "$v/memory.max") MiB, of the ferrets soft $(num "$v/../memory.high") hard $(num "$v/../memory.max")"; fi
    m=$(num "$v/memory.max"); if [ "$m" != "$edge" ]; then edge=$m; echo "CAP $(date +%T) edge now $m MiB, of the ferrets soft $(num "$v/../memory.high") hard $(num "$v/../memory.max")"; fi
    c=$(num "$v/memory.current")
    if [ "$c" -lt 150 ]; then [ "$low" = 0 ] && echo "CAP $(date +%T) nearly empty: $c MiB (before that $top; the kernel's highest ever $(num "$v/memory.peak"))"; low=1; top=0; else low=0; fi
    if [ "$c" -ge 150 ] && [ "$c" -ge $((top + 30)) ]; then top=$c; echo "CAP $(date +%T) $c MiB: own $(($(of anon "$v/memory.stat") / 1048576)), files $(($(of file "$v/memory.stat") / 1048576)), highest ever $(num "$v/memory.peak"), ended by the kernel $(of oom_kill "$v/memory.events")"; fi
  done; sleep 0.2
done
