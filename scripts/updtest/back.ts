/**
 * back.ts <oldTree> <newTree> — THE WAY BACK: OLD (Work on, a lead with an agenda item, ferrets) -> NEW -> OLD again on the SAME home.
 * Printed at each stage: did the daemon start (the boot-log words if not), the ferrets (state), the agenda, board status, a new start, the version.
 */
import { chmodSync, existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, PROJ, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const OLD = process.argv[2] ?? '';
const NEW = process.argv[3] ?? '';
const cbOld = process.env.UT_CBIN_OLD as string;
const cbNew = process.env.UT_CBIN_NEW as string;
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text); } catch { return {}; } })() as { stream?: boolean; model?: string };
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json({ ...message, content: [{ type: 'text', text: 'OK-BACK' }], stop_reason: 'end_turn' });
    const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK-BACK' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }],
      ['message_stop', { type: 'message_stop' }]];
    return new Response(ev.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  },
});
say(`made-up server on 127.0.0.1:${server.port}`);
prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
writeFileSync(join(BIN, 'claude'), `#!/bin/sh\nexec ${ccBin} "$@"\n`);
chmodSync(join(BIN, 'claude'), 0o755);
const show = (r: { code: number; out: string; err: string }): string => (r.out + ' ' + r.err).replace(/\s+/g, ' ').slice(0, 500);
const useBuild = (cb: string): void => { process.env.UT_CBIN = cb; rmSync(join(BIN, 'fy'), { force: true }); symlinkSync(join(cb, 'fy'), join(BIN, 'fy')); };
const ferretList = async (): Promise<string> => { const r = await call('GET', '/v1/ferrets'); const list = ((r.json as { ferrets?: { id: string; state?: string; name?: string }[] } | undefined)?.ferrets ?? (Array.isArray(r.json) ? (r.json as { id: string; state?: string; name?: string }[]) : [])); return `HTTP ${r.status}; ${list.length} ferrets: ${list.map(f => `${f.id.slice(-8)}=${f.state ?? '?'}`).join(' ')}`; };
const stage = async (label: string, tree: string, startNew: boolean): Promise<void> => {
  console.log(`\n== ${label}`);
  console.log(`  version: ${show(fy(tree, ['--version']))}`);
  console.log(`  ferrets: ${await ferretList()}`);
  console.log(`  agenda ls (lead ${leadId.slice(-8)}): ${show(fy(tree, ['agenda', 'ls', '--session', leadId]))}`);
  console.log(`  board status: ${show(fy(tree, ['board', 'status'])).slice(0, 220)}`);
  console.log(`  runtimes: ${show(fy(tree, ['runtimes'])).slice(0, 220)}`);
  if (startNew) { const s = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: 'l-deepseek', mode: 'auto', prompt: 'hi-new' }); await sleep(9000); console.log(`  a NEW start: HTTP ${s.status} ${s.text.slice(0, 160)}; after 9 s: ${await ferretList()}`); }
};
useBuild(cbOld);
const up = await startDaemon('back-old', OLD);
if (!up.ready) { console.log('OLD DID NOT START'); process.exit(2); }
const w = fy(OLD, ['plugin', 'on', 'board', '--no-restart']);
console.log(`[Work ON before] plugin on board -> ${w.code}: ${show(w).slice(0, 160)}`);
await stopDaemon('SIGTERM');
const up2 = await startDaemon('back-old2', OLD);
console.log(`[Work ON before] restarted ready=${up2.ready}`);
console.log(`secret -> ${fy(OLD, ['secret', 'set', 'DEEPSEEK_API_KEY'], `sk-made-up-${crypto.randomUUID()}`).code}`);
const la = fy(OLD, ['login', 'add', 'deepseek', '--id', 'l-deepseek', '--yes', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`]);
console.log(`login add -> ${la.code}`);
let lead = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: 'l-deepseek', mode: 'auto', prompt: 'hi-L' });
if (lead.status >= 300) { console.log(`lead start refused first: ${lead.status} ${lead.text.slice(0, 200)}; retrying in 8 s`); await sleep(8000); lead = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: 'l-deepseek', mode: 'auto', prompt: 'hi-L' }); }
const leadId = String(lead.json?.id ?? '');
const second = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: 'l-deepseek', mode: 'auto', prompt: 'hi-2' });
await sleep(10000);
const ag = fy(OLD, ['agenda', 'add', '--session', leadId, '-k', 'yesno', '--title', 'Round item before the swap', '--premise', 'Kept over the update and back?', '--context', 'Raised by the rig', 'Kept over the update and back?']);
console.log(`lead ${lead.status} ${leadId}; second ${second.status}; agenda add -> ${ag.code}: ${show(ag).slice(0, 140)}`);
await stage('STAGE 1: OLD (what they run now), before anything', OLD, false);
await stopDaemon('SIGTERM');
useBuild(cbNew);
const upN = await startDaemon('back-new', NEW);
console.log(`\nNEW daemon ready ${upN.ready} in ${upN.ms} ms`);
await stage('STAGE 2: NEW (the update done)', NEW, true);
await stopDaemon('SIGTERM');
useBuild(cbOld);
const upB = await startDaemon('back-old3', OLD);
console.log(`\nTHE WAY BACK: OLD daemon on the SAME home: ready ${upB.ready} exited ${upB.exited} in ${upB.ms} ms`);
if (!upB.ready) { try { console.log(`  boot log tail: ${readFileSync(upB.log, 'utf8').slice(-1500).replace(/\s+/g, ' ')}`); } catch { /* none */ } }
else await stage('STAGE 3: OLD again, on the home the NEW build used', OLD, true);
server.stop(true);
await stopDaemon('SIGTERM').catch(() => undefined);
process.exit(0);
