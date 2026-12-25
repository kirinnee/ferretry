import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chmodSync, writeFileSync } from 'node:fs';
import { BIN, HOME, U, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';
// (d) three generations: top lead > lead > helper. The helper dies; who is asked, when, and when the owner gets an item. Made-up names only.
const TREE = process.env.UT_TREE_KEY as string;
const out = (s: string): void => console.log(s);
prepWorld();
{ const p = join(BIN, 'claude'); const s = readFileSync(p, 'utf8'); const needle = "printf 'working\\n> '"; if (!s.includes(needle)) throw new Error('fake tui changed'); writeFileSync(p, s.replace(needle, 'exec sleep 3000')); chmodSync(p, 0o755); out('stand-in claude: after its first line it never answers and never shows the prompt again (a turn that stays open)'); }
const FYV = (args: string[]): { code: number; text: string } => { const r = fy(TREE, args); return { code: r.code, text: (r.out + r.err).replace(/\s+/g, ' ').trim() }; };
const clock = (): string => new Date().toISOString().slice(11, 19) + 'Z';
const up = await startDaemon('d1', TREE); out(`daemon ready=${up.ready}`); if (!up.ready) process.exit(2);
const outages = (): string => { try { return readFileSync(join(HOME, 'state/warden/outages.json'), 'utf8').replace(/\s+/g, ''); } catch { return 'no-file'; } };
const outLines = (): number => (readFileSync(join(HOME, 'logs/fyd.log'), 'utf8').match(/warden\.outage_began/g) ?? []).length;
out('LINE 1 (outage proof): outages.json ' + outages() + '; warden.outage_began lines ' + outLines());
const mk = (name: string, parent?: string): string => { const a = ['new', '--runtime', 'benchmade', '--name', name, ...(parent === undefined ? [] : ['--parent', parent]), 'rest and wait for the owner (made up)']; const r = FYV(a); out('  fy new ' + name + ': rc=' + r.code + ' ' + r.text.slice(0, 200)); return (r.text.match(/\b([a-z0-9]{8}-[a-f0-9]{8})\b/) ?? [])[1] ?? ''; };
const T = mk('Top Lead'); await sleep(3000); const M = mk('Mid Lead', T); await sleep(3000); const H = mk('Helper Hand', M); await sleep(20000);
out(`ids: top=${T} lead=${M} helper=${H}`);
out('  status top: ' + FYV(['status', T]).text.slice(0, 300)); out('  status lead: ' + FYV(['status', M]).text.slice(0, 300)); out('  status helper: ' + FYV(['status', H]).text.slice(0, 300));
// find the ONE program process of the helper (read /proc; exactly one match or no kill)
const pids = readdirSync('/proc').filter(n => /^\d+$/.test(n));
const cand: { pid: number; cmd: string }[] = [];
for (const p of pids) { try { const env = readFileSync(`/proc/${p}/environ`, 'utf8'); if (!env.includes(H)) continue; const cmd = readFileSync(`/proc/${p}/cmdline`, 'utf8').replace(/\0/g, ' ').trim(); cand.push({ pid: Number(p), cmd: cmd.slice(0, 140) }); } catch { /* gone */ } }
out('  processes that carry the helper id: ' + cand.map(c => `${c.pid}[${c.cmd}]`).join(' | '));
const prog = cand.filter(c => (/claude/.test(c.cmd) || /^sleep 3000/.test(c.cmd)) && !/tmux/.test(c.cmd));
if (prog.length !== 1) { out('  NOT exactly one program process (' + prog.length + '): no kill done'); await stopDaemon('SIGTERM'); out('W99 NOKILL'); process.exit(4); }
const t0 = Date.now(); out(`=== ${clock()} helper stopped: killing its ONE program process ${prog[0]!.pid}`); process.kill(prog[0]!.pid, 'SIGKILL');
let last = '';
for (let k = 0; k < 50; k++) { await sleep(30000); const sec = Math.round((Date.now() - t0) / 1000);
  const st = FYV(['warden', 'stops']).text.slice(0, 700); const logTxt = readFileSync(join(HOME, 'logs/fyd.log'), 'utf8').split('\n').filter(l => /warden_stop|stop_asked|stops?_ladder|stop_ladder|warden\.stop|owner_item|ladder/i.test(l)).map(l => { const m = l.match(/"at":"([^"]*)".*?"message":"([^"]*)"(.*)/); return m ? m[1]!.slice(11, 19) + ' ' + m[2] + ' ' + (m[3] ?? '').slice(0, 150) : ''; }).filter(Boolean).slice(-6).join(' // ');
  const ag = FYV(['agenda', '--json']).text; const items = (ag.match(/"id"/g) ?? []).length; const cur = st + '#' + logTxt + '#' + items;
  if (cur !== last || k % 6 === 0) out(`  [+${Math.floor(sec / 60)}m${sec % 60}s ${clock()}] stops: ${st} || log: ${logTxt} || agenda items: ${items}`);
  last = cur; }
out('  helper sends/queue (lead): ' + FYV(['queue', M]).text.slice(0, 500)); out('  helper sends/queue (top): ' + FYV(['queue', T]).text.slice(0, 500));
out('  final agenda: ' + FYV(['agenda', '--json']).text.slice(0, 900));
await stopDaemon('SIGTERM').catch(() => undefined); out('W99 DONE');
