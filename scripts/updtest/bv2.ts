// PR 4804 walk (rows 1-8 by command). Made-up sign-ins only; the company is company.ts in this network space.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { HOME, USER_HOME, PROJ, U, call, fy, prepWorld, run, say, sleep, startDaemon, stopDaemon, envFor } from './lib.ts';

const TREE = process.env.UT_TREE_KEY as string;
const out = (s: string): void => console.log(s);
const LOG = join(U, 'company.log');
const lines = (): string[] => (existsSync(LOG) ? readFileSync(LOG, 'utf8').split('\n').filter(l => l !== '') : []);
const count = (): { claude: number; codex: number; other: number; auth: string } => {
  const l = lines();
  const claude = l.filter(x => x.includes(' GET /api/oauth/usage ')).length;
  const codex = l.filter(x => x.includes(' GET /backend-api/wham/usage ')).length;
  return { claude, codex, other: l.length - claude - codex, auth: `${l.filter(x => x.includes('authorization=yes')).length}/${l.length} with an Authorization header` };
};
let last = count();
const delta = (label: string): string => { const c = count(); const d = `${label}: server saw claude-usage +${c.claude - last.claude}, codex-usage +${c.codex - last.codex}, other +${c.other - last.other} (total ${c.claude}/${c.codex}/${c.other}; ${c.auth})`; last = c; return d; };
const setNum = (five: number, seven: number, cx: number, resetMin = 180): void => { writeFileSync(join(U, 'company.num'), `${five}:${seven}:${cx}`); writeFileSync(join(U, 'company.reset'), String(resetMin)); };
const mode = (m: string): void => writeFileSync(join(U, 'company.mode'), m);
const fyOut = (args: string[]): string => { const r = fy(TREE, args); return `rc=${r.code} ${(r.out + r.err).replace(/\s+/g, ' ').trim().slice(0, 700)}`; };
const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 12);
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
const claudeFile = join(USER_HOME, '.claude', '.credentials.json');
const codexFile = join(USER_HOME, '.codex', 'auth.json');
const writeClaude = (expiresAt: number): void => { mkdirSync(join(USER_HOME, '.claude'), { recursive: true, mode: 0o700 }); writeFileSync(claudeFile, JSON.stringify({ claudeAiOauth: { accessToken: 'made-up-access', refreshToken: 'made-up-refresh', expiresAt } }), { mode: 0o600 }); chmodSync(claudeFile, 0o600); };
const writeCodex = (): void => { mkdirSync(join(USER_HOME, '.codex'), { recursive: true, mode: 0o700 }); writeFileSync(codexFile, JSON.stringify({ tokens: { access_token: `x.${b64({ exp: Math.floor(Date.now() / 1000) + 8 * 3600 })}.x`, refresh_token: 'made-up', account_id: 'made-up' } }), { mode: 0o600 }); chmodSync(codexFile, 0o600); };
const loginDir = join(HOME, 'config', 'logins');
const writeLogin = (id: string, harness: string): void => { mkdirSync(loginDir, { recursive: true }); writeFileSync(join(loginDir, `${id}.yaml`), `harness: ${harness}\nstore: host\n`); };
const logins = async (): Promise<string> => { const r = await call('GET', '/v1/logins'); const arr = (r.json?.logins ?? r.json ?? []) as any[]; return Array.isArray(arr) ? arr.map(l => `${l.id}: ${JSON.stringify(l.status ?? {}).slice(0, 200)} usage=${JSON.stringify(l.usage ?? l.quota ?? l.checkNow ?? '').slice(0, 200)}`).join('\n    ') : r.text.slice(0, 500); };

prepWorld();
const up = await startDaemon('v1', TREE); out(`daemon ready=${up.ready}`); if (!up.ready) process.exit(2);
out(`plugin on board: ${fyOut(['plugin', 'on', 'board']).slice(0, 80)}`);
await stopDaemon('SIGTERM'); const up2 = await startDaemon('v2', TREE); out(`restarted ready=${up2.ready}`); await sleep(4000);
out(`board on: ${fyOut(['board', 'on', '--project', 'Unfiled']).slice(0, 100)}`);
out(`runtime link: ${fyOut(['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']).slice(0, 60)}`); await sleep(3000);
const start = async (name: string, extra: Record<string, unknown> = {}): Promise<string> => { for (let i = 0; i < 4; i++) { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'cc-host', name, prompt: 'hi', ...extra }); if (r.status < 300) return String(r.json?.id ?? ''); await sleep(5000); } return ''; };
const envOf = (id: string): Record<string, string> | undefined => { for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) { try { const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0'); if (env.includes(`FY_SESSION_ID=${id}`) && env.some(e => e.startsWith('FY_SESSION_TOKEN='))) return Object.fromEntries(env.filter(e => e.includes('=')).map(e => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)])); } catch { /* gone */ } } return undefined; };
const cli = join(process.env.UT_CBIN as string, 'fy');
const cache: Record<string, Record<string, string>> = {};
const as = (id: string, args: string[]): string => { const e = envOf(id) ?? cache[id]; if (e !== undefined) cache[id] = e; if (e === undefined) return 'NO PROCESS ENV'; const r = run([cli, ...args], { cwd: PROJ, env: { ...envFor(), ...e } }); return `rc=${r.code} ${(r.out + r.err).replace(/\s+/g, ' ').trim().slice(0, 700)}`; };
const rec = async (id: string): Promise<any> => (await call('GET', `/v1/ferrets/${id}`)).json;
const sends = async (id: string): Promise<string> => (await call("GET", `/v1/ferrets/${id}/sends`)).text.slice(0, 9000);
const kindsOf = (txt: string): string => { const m = [...txt.matchAll(/"senderKind":"([^"]+)"/g)].map(x => x[1]); const s = [...txt.matchAll(/"sendId":"([^"]+)"/g)].map(x => x[1]); return `senderKind=${m.join(',') || '(no field)'} sendIds=${s.join(', ')}`; };
const mkTask = (who: string, title: string, parent: string, assignee: string): string => { const r = as(who, ['task', 'new', title, '--kind', 'chore', '--parent', parent, '--assignee', assignee, '--new', '--brief', 'made up', '--how-to-test', '1. made up', '--ask', 'a made-up ask', '--ask-source', 'made-up']); out(`    task new (${title}) by the lead: ${r.slice(0, 220)}`); return (r.match(/&?([CF]\d+) created/) ?? ['', ''])[1] as string; };
const endItself = (id: string): string => { const hit: string[] = []; for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) { try { const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0'); if (env.includes(`FY_SESSION_ID=${id}`) && /\/bin\/claude/.test(readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ')) && /^(sh|dash|bash|claude)$/.test(readFileSync(`/proc/${pid}/comm`, 'utf8').trim())) { process.kill(Number(pid), 'SIGTERM'); hit.push(pid); } } catch { /* gone */ } } return `ended its own program (pids ${hit.join(',') || 'none found'})`; };
const notes = (T: string): number => (fyOut(['task', 'show', T, '--yaml']).match(/Not delivered/g) ?? []).length;
// ---------- setup: a lead with its own task F1, a helper
const L = await start('lead'); await sleep(14_000);
const F1 = (fyOut(['board', '--project', 'Unfiled']).match(/F\d+/) ?? [''])[0]; out(`lead L=${L}; its own task: ${F1}`);
const H = await start('helper', { parent: L }); await sleep(12_000);
// ---------- ROW 1
out('\n=== ROW 1: lead RUNNING, a helper task in New (made by the lead), the helper says done');
const T1 = mkTask(L, 'Helper part one', F1, H); out(`  task ${T1}: ${fyOut(['task', 'show', T1]).slice(0, 260)}`);
out(`  helper focus: ${as(H, ['task', 'focus', T1])}`);
const q0 = fyOut(['queue', L]); out(`  helper says done: ${as(H, ['signal', 'done', 'part one finished'])}`); await sleep(15_000);
const q1 = fyOut(['queue', L]); out(`  fy queue lead: ${q1.replace(/\s+/g, ' ').slice(0, 700)}`);
out(`  sends ledger: ${kindsOf(await sends(L))}`); out(`  lead chat text now: ${(fy(TREE, ['transcript', L, '--json', '--limit', '8']).out).replace(/\s+/g, ' ').slice(-600)}`);
// ---------- ROW 2
out('\n=== ROW 2: lead stopped BY HAND, the helper (own task still in New) says done twice');
{ const L2 = await start('lead2'); await sleep(14_000); const F2 = (fyOut(['board', '--project', 'Unfiled', '--ferret', L2]).match(/[CF]\d+/) ?? [''])[0];
  const H2 = await start('helper2', { parent: L2 }); await sleep(12_000);
  const T2 = mkTask(L2, 'Helper part two', F2, H2); out(`  lead ${L2} own task ${F2}; helper task ${T2}; helper focus: ${as(H2, ['task', 'focus', T2])}`);
  const r0 = await rec(L2); out(`  stop the lead: ${fyOut(['stop', 'orphan', L2, '--yes']).slice(0, 100)}`); await sleep(6000); const r1 = await rec(L2);
  const q0 = fyOut(['queue', L2]).split('\n').length; const n0 = (await sends(L2)).length;
  out(`  helper done (1, as the helper): ${as(H2, ['signal', 'done', 'part two finished'])}`); out(`  helper done (1, host --session): ${fyOut(['signal', 'done', 'part two finished', '--session', H2]).slice(0, 120)}`); await sleep(12_000);
  out(`  helper done (2, same key, host --session): ${fyOut(['signal', 'done', 'part two finished', '--session', H2]).slice(0, 120)}`); await sleep(12_000);
  out(`  a message to the helper (its own turn): ${fyOut(['send', H2, 'please check the part again']).slice(0, 80)}`); await sleep(20_000);
  const r2 = await rec(L2);
  out(`  lead state: before stop ${r0.state}; after stop ${r1.state}; after the dones ${r2.state}; launchCount ${r1.launchCount} -> ${r2.launchCount}; record ${JSON.stringify(r1) === JSON.stringify(r2) ? 'IDENTICAL' : 'CHANGED'}`);
  out(`  'Not delivered' notes on ${T2}: ${notes(T2)}; task show: ${fyOut(['task', 'show', T2, '--yaml']).replace(/\s+/g, ' ').slice(0, 700)}`);
  out(`  fy queue lead (the LEAD's own queue after the stop): ${fyOut(['queue', L2]).replace(/\s+/g, ' ').slice(0, 500)}`);
  out(`  lead ledger: ${kindsOf(await sends(L2))}`); }
// ---------- ROW 4
out('\n=== ROW 4: a lead that ENDED BY ITSELF, an alert about its task');
const L4 = await start('lead4'); await sleep(14_000); const F4 = (fyOut(['board', '--project', 'Unfiled', '--ferret', L4]).match(/F\d+/) ?? [''])[0];
const H4 = await start('helper4', { parent: L4 }); await sleep(12_000);
const T4 = mkTask(L4, 'Helper part four', F4, H4); as(H4, ['task', 'focus', T4]);
out(`  lead ends itself: ${endItself(L4)}`); await sleep(15_000); const e0 = await rec(L4); out(`  lead state ${e0.state}, launchCount ${e0.launchCount}; queue before: ${fyOut(['queue', L4]).replace(/\s+/g, ' ').slice(0, 200)}`);
out(`  helper says done: ${fyOut(['signal', 'done', 'part four finished', '--session', H4]).slice(0, 120)}`); await sleep(25_000); const e1 = await rec(L4);
out(`  lead after: state ${e1.state}, launchCount ${e0.launchCount} -> ${e1.launchCount}; queue: ${fyOut(['queue', L4]).replace(/\s+/g, ' ').slice(0, 500)}; ledger: ${kindsOf(await sends(L4))}`);
// ---------- ROW 5
out('\n=== ROW 5: lead ended, two different alerts at the same moment');
const L5 = await start('lead5'); await sleep(14_000); const F5 = (fyOut(['board', '--project', 'Unfiled', '--ferret', L5]).match(/F\d+/) ?? [''])[0];
const Ha = await start('helper5a', { parent: L5 }); const Hb = await start('helper5b', { parent: L5 }); await sleep(12_000);
const Ta = mkTask(L5, 'Part five a', F5, Ha); const Tb = mkTask(L5, 'Part five b', F5, Hb); as(Ha, ['task', 'focus', Ta]); as(Hb, ['task', 'focus', Tb]);
out(`  lead ends itself: ${endItself(L5)}`); await sleep(15_000); const g0 = await rec(L5); out(`  lead5 state ${g0.state}, launchCount ${g0.launchCount}`);
await Promise.all([ (async () => out(`  helper a done: ${fyOut(['signal', 'done', 'a finished', '--session', Ha]).slice(0, 100)}`))(), (async () => out(`  helper b done: ${fyOut(['signal', 'done', 'b finished', '--session', Hb]).slice(0, 100)}`))() ]);
await sleep(30_000); const g1 = await rec(L5);
out(`  lead after: state ${g1.state}, launchCount ${g0.launchCount} -> ${g1.launchCount}; queue: ${fyOut(['queue', L5]).replace(/\s+/g, ' ').slice(0, 700)}; ledger: ${kindsOf(await sends(L5))}; notes ${notes(Ta)}/${notes(Tb)}`);
out('\nBV2 DONE');
