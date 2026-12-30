/** Every way a model file may be broken, each in a program of its own with 30 seconds. */
const kinds = ['native', 'wasm'], cases: string[][] = [];
for (const f of ['asr', 'vad']) { for (const c of ['0', '0.1', '0.5', '0.99']) cases.push([f, 'cut', c]); for (const c of ['1', '4', '5', '100', '5000', '-1', '-4']) cases.push([f, 'cutbytes', c]); for (const [h, n] of [['head', 90], ['big', 60], ['any', 40], ['many', 15]] as const) for (let i = 0; i < n; i += 1) cases.push([f, h, String(i)]); }
const all: Record<string, number> = {}, bad: string[] = []; let done = 0; const began = Date.now();
const tell = (): void => { console.log(`SO FAR ${done} of ${cases.length * kinds.length}, ${Math.round((Date.now() - began) / 1000)} s`); for (const [k, n] of Object.entries(all).sort()) console.log(`BREAK|${k} | ${n}`); for (const line of bad.slice(0, 40)) console.log(`BAD|${line}`); console.log(`TO LOOK AT ${bad.length}`); };
process.on('SIGTERM', () => { tell(); process.exit(1); });
for (const kind of kinds) { const queue = [...cases]; await Promise.all(Array.from({ length: 4 }, async () => { for (let one = queue.shift(); one !== undefined; one = queue.shift()) {
  const child = Bun.spawn(['bun', `${import.meta.dir}/break-one.ts`, kind, ...one], { stdout: 'pipe', stderr: 'pipe' }); let late = false; const timer = setTimeout(() => { late = true; child.kill(9); }, 30_000);
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]); await child.exited; clearTimeout(timer); done += 1;
  const mb = Math.round((child.resourceUsage()?.maxRSS ?? 0) / 1e6); const end = late ? 'NO END IN 30 s' : out.startsWith('REFUSED') ? 'refused with a reason' : out.startsWith('TAKEN') ? `taken, ${out.slice(6, 17).trim()}` : `CRASHED ${child.signalCode ?? child.exitCode}`;
  const key = `${kind} ${one[0]} ${one[1]?.startsWith('cut') ? 'cut' : one[1]}: ${end}`; all[key] = (all[key] ?? 0) + 1; if (/CRASH|NO END/.test(end) || mb > 700) bad.push(`${kind} ${one.join(' ')} ${end} ${mb} MB ${err.replace(/\s+/g, ' ').slice(0, 260)}`); } })); }
tell(); console.log(`BREAK OVER, ${done} done`);
