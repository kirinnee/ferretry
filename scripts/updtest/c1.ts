/**
 * c1.ts <tree> — WORK ON OVER A SWAP (as on the owner's 5.0): a home with the Work plugin (board) off, 2 real Claude Code ferrets running (one in a long call),
 * `fy plugin on board --no-restart`, then `fy plugin on agenda --no-restart`, then the daemon is swapped (SIGTERM + start, same build as a rehearsal, UT_CBIN2 = another).
 * Saw: plugins on, both ferrets go on, terminal/browser lists answer, config folder names+hashes before/after, damaged stores, a ferret's question shows as an item.
 */
import { chmodSync, existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, PROJ, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon, TREES } from './lib.ts';

const tree = process.argv[2] ?? '';
if (tree === '' || !existsSync(TREES[tree] as string)) throw new Error('usage: c1.ts <tree>');
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const LONGMS = Number(process.env.UT_LONGMS ?? '150000');
const REPLY = 'SYNTHETIC-REPLY-C1';
const fyBin = join(process.env.UT_CBIN ?? '', 'fy');
let toolResult = '';
const model = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'POST') return new Response('{}', { headers: { 'content-type': 'application/json' } });
    const raw = await request.text();
    const body = JSON.parse(raw || '{}') as { stream?: boolean; model?: string; messages?: { role?: string; content?: unknown }[] };
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model ?? 'fake-model', content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json(message);
    const lastUser = JSON.stringify([...(body.messages ?? [])].reverse().find(m => m.role === 'user')?.content ?? '');
    const hasResult = lastUser.includes('tool_result');
    if (hasResult) toolResult = lastUser.replace(/\\n/g, ' ').slice(0, 700);
    const head = `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { ...message, content: [], stop_reason: null } })}\n\n`;
    const tail = [['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }], ['message_stop', { type: 'message_stop' }]].map(([n, d]) => `event: ${n as string}\ndata: ${JSON.stringify(d)}\n\n`).join('');
    if (lastUser.includes('RUN-ASK') && !hasResult) {
      const command = `${fyBin} agenda add -k yesno --title "may I continue" --premise "A ferret needs a yes or no" --context "asked after the swap" "May I continue?"`;
      const ev = [['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_ask', name: 'Bash', input: {} } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'ask the owner' }) } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } }], ['message_stop', { type: 'message_stop' }]].map(([n, d]) => `event: ${n as string}\ndata: ${JSON.stringify(d)}\n\n`).join('');
      return new Response(head + ev, { headers: { 'content-type': 'text/event-stream' } });
    }
    if (!(lastUser.includes('LONGCALL') && !hasResult && !String(body.model ?? '').includes('haiku'))) return new Response(head + tail, { headers: { 'content-type': 'text/event-stream' } });
    const enc = new TextEncoder();
    return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode(head)); setTimeout(() => { try { c.enqueue(enc.encode(tail)); c.close(); } catch { /* gone */ } }, LONGMS); } }), { headers: { 'content-type': 'text/event-stream' } });
  },
});
prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
symlinkSync(ccBin, join(BIN, 'claude'));
chmodSync(join(BIN, 'claude'), 0o755);
if (process.env.UT_CBIN !== undefined && !existsSync(join(BIN, 'fy'))) symlinkSync(fyBin, join(BIN, 'fy'));
const one = (r: { code: number; out: string; err: string }, n = 380): string => `exit ${r.code}: ${(r.out + ' ' + r.err).replace(/\s+/g, ' ').trim().slice(0, n)}`;
const snapshot = (): string => Bun.spawnSync(['sh', '-c', `cd ${HOME}/config && find . -type f -not -path './.schema/*' | sort | xargs sha256sum | awk '{print substr($1,1,10) " " $2}'`], { stdout: 'pipe' }).stdout.toString();
const plugins = (): string => fy(tree, ['plugin', 'ls']).out.split('\n').filter(l => /board|agenda|work|plugin/iu.test(l)).map(l => l.replace(/\s+/g, ' ').trim().slice(0, 150)).join(' ¦ ');
const stateOf = async (id: string): Promise<string> => { const res = await call('GET', `/v1/ferrets/${id}`); const j = res.json as Record<string, unknown> | undefined; const o = (j?.ferret ?? j) as Record<string, unknown> | undefined; return res.status !== 200 ? `HTTP ${res.status}` : String(o?.status ?? o?.state ?? 'unknown'); };

let up = await startDaemon('c1a', tree);
if (!up.ready) { say('DAEMON DID NOT START'); process.exit(2); }
say(`plugins at the start: ${plugins()}`);
// Work (board) OFF, as on the owner's home; restart so that it is really off
const o1 = fy(tree, ['plugin', 'off', 'board', '--no-restart']);
say(`fy plugin off board --no-restart -> ${one(o1)}`);
if (o1.code !== 0) { const o2 = fy(tree, ['plugin', 'off', 'board', '--no-restart', '--with-dependents']); say(`  again with --with-dependents -> ${one(o2)}`); }
say(`plugins after writing: ${plugins()}`);
await stopDaemon('SIGTERM');
up = await startDaemon('c1b', tree);
say(`daemon restarted with Work off: ready=${up.ready}; plugins: ${plugins()}`);
say(`fy board status with Work off -> ${one(fy(tree, ['board', 'status']), 200)}`);
say("fy agenda ls with Work off: (needs a session; asked after the ferrets exist)");
// two real Claude Code ferrets; the second asks for a long call
fy(tree, ['secret', 'set', 'C1_KEY'], `made-up-${crypto.randomUUID()}`);
fy(tree, ['runtime', 'link', 'claude-code', '--yes', '--name', 'c1-host']);
fy(tree, ['login', 'add', 'claude-code', '--id', 'c1-env', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:C1_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${model.port}`]);
await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
const ids: string[] = [];
for (const name of ['ConeA', 'ConeB']) { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'c1-env', name, prompt: 'hi' }); say(`start ${name}: HTTP ${r.status}`); if (r.json?.id) ids.push(String(r.json.id)); }
for (const id of ids) for (let i = 0; i < 60; i++) { if (fy(tree, ['transcript', id, '--json', '--limit', '60']).out.includes(REPLY)) break; await sleep(500); }
fy(tree, ['send', ids[1] as string, 'LONGCALL please do the long thing']);
for (let i = 0; i < 60 && (await stateOf(ids[1] as string)) !== 'working'; i++) await sleep(500);
const before = { states: await Promise.all(ids.map(stateOf)), cfg: snapshot() };
say(`BEFORE: ferret states ${before.states.join(',')} (the second is in a ${LONGMS / 1000} s call); config files ${before.cfg.split('\n').filter(Boolean).length}`);
// bring Work back, no restart
const on1 = fy(tree, ['plugin', 'on', 'board', '--no-restart']);
say(`fy plugin on board --no-restart -> ${one(on1)}`);
say(`plugins after 'on board' alone: ${plugins()}`);
const on2 = fy(tree, ['plugin', 'on', 'agenda', '--no-restart']);
say(`fy plugin on agenda --no-restart -> ${one(on2)}`);
say(`plugins after 'on agenda' too: ${plugins()}`);
const mid = snapshot();
// the swap
const t0 = Date.now();
const stopped = await stopDaemon('SIGTERM');
say(`swap: old daemon SIGTERM exited=${stopped.exited} in ${stopped.ms} ms`);
const log2Start = Date.now();
up = await startDaemon('c1c', tree);
const tReady = Date.now();
say(`swap: new daemon ready=${up.ready} after ${up.ms} ms (total ${tReady - t0} ms)`);
say(`plugins now: ${plugins()}`);
const lines: string[] = [];
for (const at of [0, 5, 15, 30, 60, 120, 160]) {
  const w = tReady + at * 1000 - Date.now(); if (w > 0) await sleep(w);
  lines.push(`+${at}s ferret states ${(await Promise.all(ids.map(stateOf))).join(',')}`);
  say(lines[lines.length - 1] as string);
  if (at === 0) {
    say(`fy board status -> ${one(fy(tree, ['board', 'status']), 220)}`);
    say(`fy agenda ls -> ${one(fy(tree, ["agenda", "ls", "--session", ids[0] as string]), 220)}`);
    say(`fy terminal slots -> ${one(fy(tree, ["terminal", "slots"]), 220)}`);
    say(`fy browser status -> ${one(fy(tree, ["browser", "status"]), 220)}`);
    say(`fy terminal ls -> ${one(fy(tree, ["terminal", "slots", "--json"]), 160)}`);
    say(`fy browser ls -> ${one(fy(tree, ["browser", "status", "--json"]), 160)}`);
  }
}
// a ferret's question now shows as an item
fy(tree, ['send', ids[0] as string, 'RUN-ASK please']);
for (let i = 0; i < 40 && toolResult === ''; i++) await sleep(1000);
say(`the ferret's tool result: ${toolResult.slice(0, 400) || '(none in 40 s)'}`);
const items = fy(tree, ["agenda", "ls", "--session", ids[0] as string]);
say(`fy agenda ls after the ferret asked -> ${one(items, 400)}`);
const after = snapshot();
const diff = Bun.spawnSync(['sh', '-c', `diff <(printf %s '${before.cfg}') <(printf %s '${after}') || true`], { stdout: 'pipe', shell: undefined as never }).stdout.toString();
const log = (() => { try { return readFileSync(join(HOME, 'logs/fyd.log'), 'utf8'); } catch { return ''; } })();
const damaged = log.split('\n').filter(l => /damaged|StoreDamaged|could not be opened|not built from this schema|too_old/iu.test(l) && !/Mailbox/u.test(l)).length;
say(`fy browser status --ferret -> ${one(fy(tree, ['browser', 'status', '--ferret', ids[0] as string]), 200)}`);
// THE WAY BACK: both off with --no-restart, then an ordinary restart
const offA = fy(tree, ['plugin', 'off', 'agenda', '--no-restart']);
say(`fy plugin off agenda --no-restart -> ${one(offA)}`);
const offB = fy(tree, ['plugin', 'off', 'board', '--no-restart']);
say(`fy plugin off board --no-restart -> ${one(offB)}`);
const back = snapshot();
await stopDaemon('SIGTERM');
const upBack = await startDaemon('c1d', tree);
say(`way back: daemon restarted ready=${upBack.ready}; fy board status -> ${one(fy(tree, ['board', 'status']), 160)}; ferrets: ${(await Promise.all(ids.map(stateOf))).join(',')}`);
say(`way back: config files vs the start (names+hashes): ${back === before.cfg ? 'IDENTICAL to before Work was turned on' : 'differs'}`);
for (const x of back.split('\n').filter(Boolean)) if (!before.cfg.split('\n').includes(x)) say(`   differs: ${x}`);
const errs = Bun.spawnSync(['sh', '-c', `grep -ac 'damaged' ${HOME}/logs/fyd.log; find ${HOME}/state -name '*.dirty' | wc -l`], { stdout: 'pipe' }).stdout.toString().replace(/\n/g, ' ');
say(`way back: damaged lines / .dirty markers: ${errs}`);
console.log('\nC1 WORK ON OVER A SWAP RESULT');
console.log(`  plugins before: Work off; after 'on board' alone: ${(on1.out + on1.err).replace(/\s+/g, ' ').slice(0, 200)}`);
for (const l of lines) console.log(`  ${l}`);
console.log(`  config before vs after the whole run (names+hashes): ${before.cfg === after ? 'IDENTICAL' : 'DIFFERENT'}; before-vs-mid (after the two plugin writes): ${before.cfg === mid ? 'identical' : 'differs'}`);
const bl = new Set(before.cfg.split('\n').filter(Boolean)); const al = new Set(after.split('\n').filter(Boolean));
for (const x of al) if (!bl.has(x)) console.log(`    changed/new: ${x}`);
for (const x of bl) if (!al.has(x)) console.log(`    was/gone: ${x}`);
console.log(`  damaged-store lines in fyd.log: ${damaged}; marker files: ${Bun.spawnSync(['sh', '-c', `find ${HOME}/state -name '*.dirty' | wc -l`], { stdout: 'pipe' }).stdout.toString().trim()}`);
void log2Start; void diff;
await stopDaemon('SIGTERM').catch(() => undefined);
model.stop(true);
process.exit(0);
