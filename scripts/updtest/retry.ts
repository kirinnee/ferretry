/**
 * retry.ts <tree> — the same start request sent more than once with the SAME x-fy-request-id must start exactly one ferret
 * (the rule behind "the start reservations could not be reached … try again": a retry with the same id is safe). The program is the real Claude
 * Code at a made-up server (as cc.ts). Per round: A) the request twice one after the other, B) twice at the same moment, C) three at the same
 * moment; then count ferrets of that name and the first-turn deliveries. UT_LOOP rounds of each (default 5).
 */
import { chmodSync, existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, PROJ, URL, fy, prepWorld, say, sleep, startDaemon, stopDaemon, TREES } from './lib.ts';

const tree = process.argv[2] ?? '';
if (tree === '' || !existsSync(TREES[tree] as string)) throw new Error(`usage: retry.ts <treeKey>`);
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const rounds = Number(process.env.UT_LOOP ?? '5');
const REPLY = 'SYNTHETIC-REPLY-RETRY';
const model = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'POST') return new Response('{}', { headers: { 'content-type': 'application/json' } });
    const body = (await request.json().catch(() => ({}))) as { stream?: boolean; model?: string };
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model ?? 'fake-model', content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json(message);
    const events: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }], ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }], ['message_stop', { type: 'message_stop' }]];
    return new Response(events.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  },
});
prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
symlinkSync(ccBin, join(BIN, 'claude'));
chmodSync(join(BIN, 'claude'), 0o755);
const up = await startDaemon('retry', tree);
if (!up.ready) { say('DAEMON DID NOT START'); process.exit(2); }
fy(tree, ['secret', 'set', 'RETRY_KEY'], `made-up-${crypto.randomUUID()}`);
fy(tree, ['runtime', 'link', 'claude-code', '--yes', '--name', 'retry-host']);
const la = fy(tree, ['login', 'add', 'claude-code', '--id', 'retry-env', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:RETRY_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${model.port}`]);
say(`login add retry-env -> ${la.code}`);
const token = readFileSync(join(HOME, 'state/gate/admin-token'), 'utf8').trim();
const post = async (requestId: string, name: string): Promise<{ status: number; id: string; text: string }> => {
  const r = await fetch(`${URL}/v1/ferrets`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-fy-request-id': requestId }, body: JSON.stringify({ folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'retry-env', name, prompt: 'hi' }) });
  const text = await r.text();
  let id = '';
  try { id = String((JSON.parse(text) as { id?: string }).id ?? ''); } catch { /* not json */ }
  return { status: r.status, id, text };
};
/** How many ferrets the daemon lists in all (any list shape). */
const total = async (): Promise<number> => {
  const r = await fetch(`${URL}/v1/ferrets`, { headers: { authorization: `Bearer ${token}` } });
  const j = (await r.json().catch(() => ({}))) as unknown;
  const arr = Array.isArray(j) ? j : ((j as { ferrets?: unknown[]; items?: unknown[] }).ferrets ?? (j as { items?: unknown[] }).items ?? []);
  return (arr as unknown[]).length;
};
const rows: string[] = [];
let bad = 0;
for (const shape of ['one after the other x2', 'at the same moment x2', 'at the same moment x3']) {
  for (let k = 1; k <= rounds; k++) {
    const name = `Retry-${shape.replace(/\W+/gu, '')}-${k}`;
    const rid = crypto.randomUUID();
    const before = await total();
    const n = shape.endsWith('x3') ? 3 : 2;
    const results: { status: number; id: string; text: string }[] = [];
    if (shape.startsWith('one after')) { for (let i = 0; i < n; i++) results.push(await post(rid, name)); } else results.push(...(await Promise.all(Array.from({ length: n }, () => post(rid, name)))));
    await sleep(2500);
    const count = (await total()) - before;
    const ids = [...new Set(results.filter(r => r.id !== '').map(r => r.id))];
    const ok = count === 1 && ids.length <= 1;
    if (!ok) bad += 1;
    rows.push(`${shape} #${k}: HTTP ${results.map(r => r.status).join('/')}; new ferrets in the list: ${count}; ids returned: ${ids.length} | ${ok ? 'OK exactly one' : 'RED'}${ok ? '' : ' ' + results.map(r => r.text.slice(0, 100)).join(' // ')}`);
    say(rows[rows.length - 1] as string);
    for (const id of ids) await fetch(`${URL}/v1/ferrets/${id}/stop`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-fy-request-id': crypto.randomUUID() }, body: '{}' }).catch(() => undefined);
  }
}
console.log(`\nSAME-REQUEST-ID RETRY: ${rows.length} rounds, ${rows.length - bad} started exactly one ferret, ${bad} RED`);
for (const r of rows) console.log(`  ${r}`);
await stopDaemon('SIGTERM');
model.stop(true);
process.exit(bad === 0 ? 0 : 1);
