/** THROWAWAY, never merged. Forty looks a second at voice's own group: what is its own (no files the system takes back), for each phase the rig names. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
const manager = `/sys/fs/cgroup/user.slice/user-${process.argv[2]}.slice/user@${process.argv[2]}.service`;
const read = (p: string): string => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
const find = (): string | undefined => { try { for (const f of readdirSync(manager)) if (/fleet/u.test(f)) for (const v of readdirSync(join(manager, f))) if (/voice/u.test(v) && statSync(join(manager, f, v)).isDirectory()) return join(manager, f, v); } catch {} return undefined; };
const mib = (n: number): number => Math.round(n / 1048576);
let group = find(), phase = '', looks = 0, last = 0, gap = 0; const zero = { own: 0, anon: 0, all: 0, counted: 0, at: 0 }; let top = { ...zero }, began = Date.now(), ends = '';
const tell = (): void => { if (phase !== '') console.log(`PEAK ${phase} | own ${top.own} (${((top.at - began) / 1000).toFixed(1)} s in) | anon ${top.anon} | as Ferretry counts it (with files in use) ${top.counted} | with all files ${top.all} | group's peak since it began ${mib(Number(read(join(group ?? '', 'memory.peak'))))} | limit ${mib(Number(read(join(group ?? '', 'memory.max'))))} | looks ${looks}, widest gap ${gap} ms | ${ends}`); };
for (;;) {
  const now = read('/tmp/rig-phase').trim(); if (now !== phase) { tell(); phase = now; top = { ...zero }; looks = 0; gap = 0; last = 0; began = Date.now(); if (phase === 'STOP') break; }
  if (group === undefined || read(join(group, 'memory.stat')) === '') group = find();
  if (group !== undefined) {
    const s = read(join(group, 'memory.stat')); const of = (k: string): number => Number(new RegExp(`^${k} (\\d+)$`, 'mu').exec(s)?.[1] ?? 0);
    const own = mib(of('anon') + of('shmem') + of('kernel') - of('slab_reclaimable')); const t = Date.now(); if (last > 0) gap = Math.max(gap, t - last); last = t; looks += 1;
    if (own > top.own) { top.own = own; top.at = t; } top.anon = Math.max(top.anon, mib(of('anon'))); top.counted = Math.max(top.counted, mib(Number(read(join(group, "memory.current"))) - Math.max(0, of("active_file") + of("inactive_file") - of("file_mapped")) - of("slab_reclaimable"))); top.all = Math.max(top.all, mib(Number(read(join(group, 'memory.current')))));
    ends = read(join(group, 'memory.events')).trim().replace(/\n/gu, ', ');
  }
  await Bun.sleep(25);
}
