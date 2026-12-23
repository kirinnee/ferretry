/**
 * first4494.ts <v5> <treeKey> — PR 4494 (a restart types the first task a crash left untyped), on the COMPILED build (UT_CBIN_NEW).
 * Real Claude Code (UT_CC_BIN) at a made-up /v1/messages server, own home, own port, relay off. Rounds (UT_RA, UT_RB, default 10 each):
 *   A  start a ferret; the instant its session says `running` and the effect ledger folder does not exist yet (= recorded, pane there, first task
 *      NOT yet admitted/typed), kill -9 my own fyd; start the daemon again; wait; count how often the model server was handed the first task.
 *   B  start a ferret; the instant the effect ledger says the first task is settled (typed), kill -9; start the daemon again; wait; count again.
 * A "delivery" = a model request whose newest user message is the pointer to turn-001.md carrying this round's mark (a second typing shows as a 2nd one).
 * A round whose kill came too late (A: first task already reached the model before the kill) is counted separately and NOT as a pass.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, LOGS, PORT, PROJ, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon, U } from './lib.ts';

const TREE = process.argv[3] as string;
const cb = (process.env.UT_CBIN_NEW ?? process.env.UT_CBIN) as string;
const RA = Number(process.env.UT_RA ?? 10);
const RB = Number(process.env.UT_RB ?? 10);
const WAIT = Number(process.env.UT_WAIT ?? 40);
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const SESSIONS = join(HOME, 'state', 'ferrets', 'sessions');
const P = (line: string): void => { appendFileSync(join(U, 'progress.txt'), `${new Date().toISOString().slice(11, 23)} ${line}\n`); };

interface Seen { at: number; mark: string; tools: number }
const deliveries: Seen[] = [];
const turnPath = /\/[A-Za-z0-9_.\/-]*\/turns\/turn-\d+\.md/;
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 120,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text) as { stream?: boolean; model?: string; messages?: { role?: string; content?: unknown }[]; tools?: unknown[] }; } catch { return {}; } })() as { stream?: boolean; model?: string; messages?: { role?: string; content?: unknown }[]; tools?: unknown[] };
    const users = (body.messages ?? []).filter(m => m.role === 'user');
    const last = JSON.stringify(users[users.length - 1] ?? '');
    const tools = body.tools?.length ?? 0;
    if (body.stream === true && tools > 0 && !last.includes('tool_result')) {
      const p = last.match(turnPath);
      if (p !== null && existsSync(p[0])) {
        const mark = (readFileSync(p[0], 'utf8').match(/CRASH-[AB]-\d+/) ?? [''])[0];
        if (mark !== '') deliveries.push({ at: Date.now(), mark, tools });
      }
    }
    const message = { id: 'msg_c', type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json({ ...message, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' });
    const ev: [string, unknown][] = [
      ['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }],
      ['message_stop', { type: 'message_stop' }],
    ];
    return new Response(ev.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  },
});

prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
symlinkSync(ccBin, join(BIN, 'claude'));
chmodSync(join(BIN, 'claude'), 0o755);
rmSync(join(BIN, 'fy'), { force: true });
symlinkSync(join(cb, 'fy'), join(BIN, 'fy'));
process.env.UT_CBIN = cb;
mkdirSync(LOGS, { recursive: true });
console.log(`##### FIRST-TASK CRASH RIG (4494) tree=${TREE} bin=${cb} claude=${Bun.spawnSync([ccBin, '--version']).stdout.toString().trim()} rounds A=${RA} B=${RB} wait ${WAIT}s`);

const F = (args: string[], input?: string) => fy(TREE, args, input);
let up = await startDaemon('first-0', TREE);
if (!up.ready) { console.log('DAEMON DID NOT START'); process.exit(2); }
await call('PATCH', '/v1/security', { unlockOnOpen: false });
F(['secret', 'set', 'DEEPSEEK_API_KEY'], `sk-made-up-${crypto.randomUUID()}`);
const la = F(['login', 'add', 'deepseek', '--id', 'l-deepseek', '--yes', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`]);
console.log(`login add -> ${la.code}`); P(`login add ${la.code}`);
const rts = F(['runtimes']);
const rtName = ((rts.out + ' ' + rts.err).match(/\bl-deepseek[A-Za-z0-9._-]*/) ?? ['l-deepseek'])[0];
console.log(`runtime used: ${rtName}`);

const sessionIds = (): string[] => (existsSync(SESSIONS) ? readdirSync(SESSIONS) : []);
const ledger = (id: string): string[] => { const d = join(SESSIONS, id, 'effects'); return existsSync(d) ? readdirSync(d) : []; };
const ledgerText = (id: string): string => ledger(id).map(f => { try { return readFileSync(join(SESSIONS, id, 'effects', f), 'utf8'); } catch { return ''; } }).join('\n');
// recorded WORKING with its pane handle (state/ferrets/<id>/ferret.json), the one launch of a new conversation
const running = (id: string): boolean => { try { const j = JSON.parse(readFileSync(join(HOME, 'state', 'ferrets', id, 'ferret.json'), 'utf8')) as { state?: string; handle?: string; launchCount?: number }; return j.state === 'working' && typeof j.handle === 'string' && j.launchCount === 1; } catch { return false; } };
const logLines = (since: number): string[] => { try { return readFileSync(up.log, 'utf8').split('\n').filter(l => /first task|first-task|recover/i.test(l)).slice(-4).map(l => l.slice(0, 220)); } catch { return []; } };

interface Round { mode: string; n: number; killedAt: string; beforeKill: number; afterRestart: number; total: number; note: string; id: string }
const rounds: Round[] = [];

const doRound = async (mode: 'A' | 'B', n: number): Promise<void> => {
  const mark = `CRASH-${mode}-${n}`;
  const before = new Set(sessionIds());
  const t0 = Date.now();
  // fire the start; it returns only once typed, or fails when the daemon is killed
  void call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: rtName, mode: 'auto', name: `c${mode}${n}`, prompt: `${mark} please answer ok` }).then(r => P(`${mark} start answered HTTP ${r.status} ${r.text.slice(0, 160)}`)).catch(e => P(`${mark} start call failed: ${String(e).slice(0, 100)}`));
  P(`${mark} start sent`);
  let id = '';
  let killedAt = 'never';
  let ledgerAtKill = '';
  for (;;) {
    if (Date.now() - t0 > 25_000) break;
    if (id === '') { id = sessionIds().find(s => !before.has(s)) ?? ''; if (id === '') { await sleep(3); continue; } }
    const led = ledger(id);
    if (mode === 'A' && running(id) && led.length === 0) { killedAt = `running, effects folder absent (${Date.now() - t0} ms after the request)`; break; }
    if (mode === 'B' && led.length > 0 && /"phase":"settled"/.test(ledgerText(id))) { killedAt = `ledger settled (${Date.now() - t0} ms after the request)`; break; }
    await sleep(3);
  }
  if (killedAt === 'never') { rounds.push({ mode, n, killedAt, beforeKill: 0, afterRestart: 0, total: 0, note: 'NEVER REACHED THE KILL POINT', id }); return; }
  ledgerAtKill = ledger(id).join(',') || '(none)';
  const beforeKill = deliveries.filter(d => d.mark === mark).length;
  const k = await stopDaemon('SIGKILL');
  await sleep(500);
  up = await startDaemon(`first-${mode}${n}`, TREE);
  const tUp = Date.now();
  for (let i = 0; i < WAIT; i++) {
    await sleep(1000);
    const total = deliveries.filter(d => d.mark === mark).length;
    if (mode === 'A' && total >= 1 && i >= 10) break;
  }
  await sleep(mode === 'B' ? 6000 : 4000);
  const total = deliveries.filter(d => d.mark === mark).length;
  const lines = logLines(tUp);
  rounds.push({ mode, n, killedAt, beforeKill, afterRestart: total - beforeKill, total, note: `killed pid ${k.pid} exited=${k.exited}; ledger at kill: ${ledgerAtKill}; ledger after: ${ledger(id).join(',') || '(none)'}; daemon says: ${lines.join(' | ') || '(nothing about first tasks)'}`, id });
  // end this ferret by the API so no pane is left
  await call('POST', `/v1/ferrets/${id}/stop`, {}).catch(() => undefined);
  await sleep(1500);
};

for (let n = 1; n <= RA; n++) { await doRound('A', n); const r = rounds[rounds.length - 1] as Round; console.log(`A${n}: ${r.killedAt}; typed before the kill ${r.beforeKill}x, after the restart ${r.afterRestart}x, total ${r.total}x | ${r.note.slice(0, 380)}`); }
for (let n = 1; n <= RB; n++) { await doRound('B', n); const r = rounds[rounds.length - 1] as Round; console.log(`B${n}: ${r.killedAt}; typed before the kill ${r.beforeKill}x, after the restart ${r.afterRestart}x, total ${r.total}x | ${r.note.slice(0, 380)}`); }

const A = rounds.filter(r => r.mode === 'A'), B = rounds.filter(r => r.mode === 'B');
const aGood = A.filter(r => r.beforeKill === 0 && r.total === 1), aLate = A.filter(r => r.beforeKill > 0), aNone = A.filter(r => r.beforeKill === 0 && r.total === 0), aMany = A.filter(r => r.total > 1), aNever = A.filter(r => r.killedAt === 'never');
const bGood = B.filter(r => r.total === 1), bMany = B.filter(r => r.total > 1), bNone = B.filter(r => r.total === 0), bNever = B.filter(r => r.killedAt === 'never');
console.log(`\nROUND A (killed before typing): ${A.length} rounds; typed exactly once after the restart: ${aGood.length}; never typed: ${aNone.length}; typed MORE than once: ${aMany.length}; kill came too late (already typed before): ${aLate.length}; never reached the kill point: ${aNever.length}`);
console.log(`ROUND B (killed right after typing): ${B.length} rounds; exactly one typing in total: ${bGood.length}; typed again after the restart (total>1): ${bMany.length}; none seen: ${bNone.length}; never reached the kill point: ${bNever.length}`);
await stopDaemon('SIGTERM').catch(() => undefined);
server.stop(true);
