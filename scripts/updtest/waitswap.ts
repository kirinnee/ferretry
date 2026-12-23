/**
 * waitswap.ts <oldTree> <newTree> — `fy wait <helper>` open across a daemon swap OLD -> NEW (compiled builds: UT_CBIN_OLD / UT_CBIN_NEW).
 * A real Claude Code helper is in a long call (UT_LONGMS); two waits are opened BEFORE the swap: one with the OLD build's fy, one with the NEW build's fy.
 * The daemon is swapped (SIGTERM old, start new, same folder and port). The helper's call ends; we print what each wait said and when.
 */
import { chmodSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, PROJ, call, envFor, fy, prepWorld, say, sleep, startDaemon, stopDaemon, TREES } from './lib.ts';

const OLD = process.argv[2] ?? '';
const NEW = process.argv[3] ?? '';
if (!existsSync(TREES[OLD] as string) || !existsSync(TREES[NEW] as string)) throw new Error('usage: waitswap.ts <old> <new>');
const cbOld = process.env.UT_CBIN_OLD as string;
const cbNew = process.env.UT_CBIN_NEW as string;
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const LONGMS = Number(process.env.UT_LONGMS ?? '120000');
const REPLY = 'SYNTHETIC-REPLY-WAITSWAP';
const model = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'POST') return new Response('{}', { headers: { 'content-type': 'application/json' } });
    const body = JSON.parse((await request.text()) || '{}') as { stream?: boolean; model?: string; messages?: { role?: string; content?: unknown }[] };
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model ?? 'fake-model', content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json(message);
    const lastUser = JSON.stringify([...(body.messages ?? [])].reverse().find(m => m.role === 'user')?.content ?? '');
    const head = `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { ...message, content: [], stop_reason: null } })}\n\n`;
    const tail = [['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }], ['message_stop', { type: 'message_stop' }]].map(([n, d]) => `event: ${n as string}\ndata: ${JSON.stringify(d)}\n\n`).join('');
    if (!(lastUser.includes('LONGCALL') && !lastUser.includes('tool_result') && !String(body.model ?? '').includes('haiku'))) return new Response(head + tail, { headers: { 'content-type': 'text/event-stream' } });
    const enc = new TextEncoder();
    return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode(head)); setTimeout(() => { try { c.enqueue(enc.encode(tail)); c.close(); } catch { /* gone */ } }, LONGMS); } }), { headers: { 'content-type': 'text/event-stream' } });
  },
});
prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
symlinkSync(ccBin, join(BIN, 'claude'));
chmodSync(join(BIN, 'claude'), 0o755);
const stateOf = async (id: string): Promise<string> => { const r = await call('GET', `/v1/ferrets/${id}`); const o = ((r.json as Record<string, unknown> | undefined)?.ferret ?? r.json) as Record<string, unknown> | undefined; return r.status !== 200 ? `HTTP ${r.status}` : String(o?.state ?? o?.status ?? 'unknown'); };
process.env.UT_CBIN = cbOld;
const up = await startDaemon('ws-old', OLD);
if (!up.ready) { say('OLD DAEMON DID NOT START'); process.exit(2); }
fy(OLD, ['secret', 'set', 'WS_KEY'], `made-up-${crypto.randomUUID()}`);
fy(OLD, ['runtime', 'link', 'claude-code', '--yes', '--name', 'ws-host']);
fy(OLD, ['login', 'add', 'claude-code', '--id', 'ws-env', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:WS_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${model.port}`]);
await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
let h = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'ws-env', name: 'WaitHelper', prompt: 'hi' });
for (let k = 0; k < 8 && h.status === 409; k++) { await sleep(4000); h = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'ws-env', name: 'WaitHelper', prompt: 'hi' }); }
const id = String(h.json?.id ?? '');
say(`helper start HTTP ${h.status} id ${id}`);
await sleep(9000);
fy(OLD, ['send', id, 'LONGCALL please do the long thing']);
for (let i = 0; i < 40 && (await stateOf(id)) !== 'working'; i++) await sleep(500);
say(`helper state before the waits: ${await stateOf(id)}`);
const t0 = Date.now();
const waits: { name: string; out: string; err: string; code: number | null; endedAt: number }[] = [];
const clientEnv = (): Record<string, string> => { const e = envFor(); if (process.env.UT_NOURL === '1') delete (e as Record<string, string | undefined>).FY_URL; return e; };
const open = (name: string, fyBin: string): Promise<void> => {
  const child = Bun.spawn([fyBin, 'wait', id], { cwd: PROJ, env: clientEnv(), stdout: 'pipe', stderr: 'pipe' });
  return (async () => { const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]); const code = await child.exited; waits.push({ name, out, err, code, endedAt: Date.now() - t0 }); })();
};
const wOld = open('wait with the OLD fy', join(cbOld, 'fy'));
const wNew = open('wait with the NEW fy', join(cbNew, 'fy'));
await sleep(5000);
say(`both waits open; helper ${await stateOf(id)}`);
// the swap
if (process.env.UT_RESTARTCMD === '1') {
  const r = Bun.spawnSync([join(cbNew, 'fy'), 'daemon', 'restart'], { cwd: PROJ, env: clientEnv(), stdout: 'pipe', stderr: 'pipe', timeout: 120_000 });
  say(`fy daemon restart (NEW fy) -> exit ${r.exitCode}: ${(r.stdout.toString() + r.stderr.toString()).replace(/\s+/g, ' ').slice(0, 300)} at +${Date.now() - t0} ms`);
} else {
const stopped = await stopDaemon('SIGTERM');
say(`swap: old daemon stopped (exited=${stopped.exited}, ${stopped.ms} ms) at +${Date.now() - t0} ms`);
process.env.UT_CBIN = cbNew;
const upNew = await startDaemon('ws-new', NEW);
say(`swap: new daemon ready=${upNew.ready} (${upNew.ms} ms) at +${Date.now() - t0} ms`);
}
await Promise.race([Promise.all([wOld, wNew]), sleep(LONGMS + 90_000)]);
say(`helper after the call: ${await stateOf(id)}`);
console.log('\nFY WAIT OVER A SWAP RESULT');
for (const w of waits) console.log(`  ${w.name}: ended at +${Math.round(w.endedAt / 1000)} s, exit ${w.code}; said: ${(w.out + ' ' + w.err).replace(/\s+/g, ' ').trim().slice(0, 300)}`);
for (const n of ['wait with the OLD fy', 'wait with the NEW fy']) if (!waits.some(w => w.name === n)) console.log(`  ${n}: STILL OPEN after ${Math.round((Date.now() - t0) / 1000)} s`);
await stopDaemon('SIGTERM').catch(() => undefined);
model.stop(true);
process.exit(0);
