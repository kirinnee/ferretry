/** THROWAWAY, never merged. Stands OUTSIDE the walled-off memory and looks once a second: the daemon, every group, the kernel's own words. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const [binary = '', uid = '1001'] = process.argv.slice(2);
const read = (path: string): string => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };
const mb = (text: string): string => (/^\d+$/u.test(text.trim()) ? String(Math.round(Number(text) / 1048576)) : text.trim() || '-');
const of = (text: string, name: string): number => Number(new RegExp(`^${name} (\\d+)$`, 'mu').exec(text)?.[1] ?? 0);
const time = (): string => new Date().toISOString().slice(11, 19);
const say = (line: string): void => console.log(`OUT ${time()} ${line}`);
const user = `/sys/fs/cgroup/user.slice/user-${uid}.slice`, manager = join(user, `user@${uid}.service`);
const under = (folder: string): string[] => { try { return readdirSync(folder, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => join(folder, e.name)); } catch { return []; } };
const daemonPid = (): number | undefined => { for (const name of readdirSync('/proc')) { if (!/^\d+$/u.test(name)) continue; const args = read(`/proc/${name}/cmdline`).split('\0').filter(Boolean); if (args.length === 1 && args[0] === binary) return Number(name); } return undefined; };
const home = (): string | undefined => { let best: string | undefined, at = 0; for (const e of readdirSync('/tmp')) if (e.startsWith('fyd-')) { const f = `/tmp/${e}/h`; try { const s = Number(Bun.file(join(f, 'run', 'daemon.json')).lastModified); if (existsSync(join(f, 'run', 'daemon.json')) && s > at) { at = s; best = f; } } catch { /* gone */ } } return best; };
const line = (folder: string, name: string): string => { const stat = read(join(folder, 'memory.stat')), events = read(join(folder, 'memory.events.local')) || read(join(folder, 'memory.events')); return `${name} ${mb(read(join(folder, 'memory.current')))}(own ${Math.round(of(stat, 'anon') / 1048576)} files ${Math.round(of(stat, 'file') / 1048576)}) of ${mb(read(join(folder, 'memory.high')))}/${mb(read(join(folder, 'memory.max')))} kills ${of(events, 'oom_kill')}`; };
let was: number | undefined, logFile = '', seen = 0, longest = 0, asked = 0, unanswered = 0;
let kernel = (await Bun.$`sudo dmesg`.nothrow().quiet().text()).split('\n').length;
say(`BEGINS, I stand in ${read('/proc/self/cgroup').trim()}`);
for (;;) {
  const began = Date.now(); const pid = daemonPid();
  if (pid !== was) { say(pid === undefined ? `FERRETRY IS GONE (was ${was}); asked ${asked}, no answer ${unanswered}, longest ${longest} ms` : `FERRETRY IS THERE, ${pid}, in ${read(`/proc/${pid}/cgroup`).trim().split('/').slice(-3).join('/')}, end order ${read(`/proc/${pid}/oom_score_adj`).trim()}`); was = pid; if (pid !== undefined) { longest = 0; asked = 0; unanswered = 0; } }
  let answer = 'nobody to ask'; const h = home();
  if (pid !== undefined && h !== undefined) {
    const run = JSON.parse(read(join(h, 'run', 'daemon.json')) || '{}') as { host?: string; port?: number };
    if (run.port !== undefined) { const at = Date.now(); asked += 1; const ok = await fetch(`http://${run.host}:${run.port}/healthz`, { signal: AbortSignal.timeout(20_000) }).then(async r => { await r.text(); return r.ok ? 'answered' : `said ${r.status}`; }, e => `NO ANSWER (${(e as Error).name})`); const ms = Date.now() - at; longest = Math.max(longest, ms); if (!ok.startsWith('answered')) unanswered += 1; answer = `${ok} in ${ms} ms`; }
  }
  const status = pid === undefined ? '' : read(`/proc/${pid}/status`); const own = (k: string): number => Math.round(Number(new RegExp(`^${k}:\\s+(\\d+)`, 'mu').exec(status)?.[1] ?? 0) / 1024);
  const app = join(manager, 'app.slice'); const units = under(app).filter(f => /first|walk|daemon/u.test(f)); const fleets = under(manager).filter(f => /fleet/u.test(f)).flatMap(f => [f, ...under(f)]);
  const press = (f: string): string => /some avg10=(\S+)/u.exec(read(join(f, 'memory.pressure')))?.[1] + '/' + (/full avg10=(\S+)/u.exec(read(join(f, 'memory.pressure')))?.[1] ?? '-');
  say([`daemon ${pid ?? 'NONE'} own ${own('RssAnon')} files ${own('RssFile')}, ${answer}`, line(user, 'USER'), ...units.map(u => line(u, u.split('/').pop() ?? '')), ...fleets.map(f => line(f, (f.split('/').pop() ?? '').replace('ferretry_', ''))), `pressure user ${press(user)}${units.map(u => ` ${u.split('/').pop()} ${press(u)}`).join('')}`, `swap ${/SwapTotal:\s+(\d+)/u.exec(read('/proc/meminfo'))?.[1]}`].join(' | '));
  const told = (await Bun.$`sudo dmesg`.nothrow().quiet().text()).split('\n'); for (const l of told.slice(Math.max(0, kernel - 1))) if (/oom-kill:|Killed process|invoked oom-killer|Out of memory/u.test(l)) say(`KERNEL ${l.slice(0, 420)}`); kernel = told.length;
  if (h !== undefined) { const file = join(h, 'logs', 'fyd.log'); if (file !== logFile) { logFile = file; seen = 0; } const all = read(file); const fresh = all.slice(seen); const end = fresh.lastIndexOf('\n') + 1; seen += end; for (const l of fresh.slice(0, end).split('\n')) if (/voice\.(engine|reply|room|host)|loop|memory|shutdown|signal|oom/iu.test(l) && !/progress/u.test(l)) say(`LOG ${l.slice(0, 300)}`); }
  if (existsSync('/tmp/outside-stop')) break;
  await Bun.sleep(Math.max(0, 1000 - (Date.now() - began)));
}
