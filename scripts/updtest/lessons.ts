/**
 * lessons.ts <oldTree> <newTree> — a GLOBAL LESSONS text saved on the OLD build is whole after the update and reaches a NEW ferret ONCE.
 * Real Claude Code (UT_CC_BIN) at a made-up /v1/messages server that records every request (system + messages).
 * Steps: OLD daemon; PUT /v1/lessons/global (3 rules with quotes, & < >, accents); a ferret on OLD (baseline: does the text reach it?); swap to NEW;
 * the text read back (same bytes?); a NEW ferret: in its FIRST main request, how many times does each rule appear, and where.
 */
import { chmodSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, PROJ, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const OLD = process.argv[2] ?? '';
const NEW = process.argv[3] ?? '';
const cbOld = process.env.UT_CBIN_OLD as string;
const cbNew = process.env.UT_CBIN_NEW as string;
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const REPLY = 'SYNTHETIC-REPLY-LESSONS';
const TEXT = ['- LSN-ONE: Always answer rivers questions with the word pelican-ALPHA.', '- LSN-TWO: Prefer "double quotes" & <angle> brackets, and keep accents: ünïcode café.', '- LSN-THREE: Never end a reply with an ellipsis…'].join('\n') + '\n';
interface Seen { at: number; stream: boolean; model: string; tools: number; system: string; messages: unknown[] }
const seen: Seen[] = [];
const flat = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (b?.type === 'text' ? String(b.text) : '')).join('\n') : JSON.stringify(c));
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text); } catch { return {}; } })() as { stream?: boolean; model?: string; messages?: unknown[]; tools?: unknown[]; system?: unknown };
    seen.push({ at: Date.now(), stream: body.stream === true, model: String(body.model ?? ''), tools: body.tools?.length ?? 0, system: flat(body.system ?? ''), messages: body.messages ?? [] });
    const message = { id: `msg_${seen.length}`, type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json({ ...message, content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn' });
    const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }],
      ['message_stop', { type: 'message_stop' }]];
    return new Response(ev.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  },
});
say(`made-up /v1/messages server on 127.0.0.1:${server.port}`);
prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
writeFileSync(join(BIN, 'claude'), `#!/bin/sh\nexec ${ccBin} "$@"\n`);
chmodSync(join(BIN, 'claude'), 0o755);
const F = (tree: string, args: string[], input?: string) => fy(tree, args, input);
const show = (r: { code: number; out: string; err: string }): string => (r.out + ' ' + r.err).replace(/\s+/g, ' ').slice(0, 300);
const useBuild = (cb: string): void => { process.env.UT_CBIN = cb; rmSync(join(BIN, 'fy'), { force: true }); symlinkSync(join(cb, 'fy'), join(BIN, 'fy')); };
const waitFor = async (pred: () => boolean, ms: number): Promise<boolean> => { const t = Date.now() + ms; while (Date.now() < t) { if (pred()) return true; await sleep(250); } return pred(); };

useBuild(cbOld);
const up = await startDaemon('ls-old', OLD);
if (!up.ready) { console.log('OLD DAEMON DID NOT START'); process.exit(2); }
console.log(`old daemon: ${show(F(OLD, ['--version']))}`);
console.log(`secret set -> ${F(OLD, ['secret', 'set', 'DEEPSEEK_API_KEY'], `sk-made-up-${crypto.randomUUID()}`).code}`);
const la = F(OLD, ['login', 'add', 'deepseek', '--id', 'l-deepseek', '--yes', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`]);
console.log(`login add -> ${la.code}: ${show(la)}`);
const rtsText = F(OLD, ['runtimes']);
const rtName = ((rtsText.out + ' ' + rtsText.err).match(/\bl-deepseek[A-Za-z0-9._-]*/) ?? ['l-deepseek'])[0];
const g0 = await call('GET', '/v1/lessons/global');
console.log(`GET global (OLD, before): ${g0.status} ${g0.text.slice(0, 200)}`);
const etag = String((g0.json as { etag?: string } | undefined)?.etag ?? '');
const put = await call('PUT', '/v1/lessons/global', { text: TEXT, etag });
console.log(`PUT global (OLD): ${put.status} ${put.text.slice(0, 200)}`);
const g1 = await call('GET', '/v1/lessons/global');
const textOld = String((g1.json as { text?: string } | undefined)?.text ?? '');
console.log(`GET global (OLD, after the save): ${g1.status}; text identical to what was saved: ${textOld === TEXT}; ${textOld.length} chars`);
console.log(`fy lesson global (OLD): ${show(F(OLD, ['lesson', 'global']))}`);

const analyse = (label: string, from: number): void => {
  const first = seen.find(s => s.at >= from && s.stream && s.tools > 0);
  if (first === undefined) { console.log(`${label}: NO MAIN REQUEST SEEN`); return; }
  const sys = first.system; const msgs = JSON.stringify(first.messages);
  const out: string[] = [];
  for (const mk of ['LSN-ONE', 'LSN-TWO', 'LSN-THREE']) { const inSys = sys.split(mk).length - 1; const inMsg = msgs.split(mk).length - 1; out.push(`${mk}: system ${inSys}x, messages ${inMsg}x`); }
  const all = sys + '\n' + (first.messages as { content?: unknown }[]).map(m => flat(m.content)).join('\n');
  const whole = TEXT.trim().split('\n').every(l => all.includes(l)); const exactBlock = all.includes(TEXT.trim());
  console.log(`${label}: first main request: ${out.join(' | ')}; every rule line whole (exact bytes) in it: ${whole}; the whole text as ONE block: ${exactBlock}`);
  const k = all.indexOf('LSN-ONE');
  if (k >= 0) console.log(`  context: ${all.slice(Math.max(0, k - 160), k + 60).replace(/\s+/g, ' ')}`);
};
const aAt = Date.now();
const a = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: rtName, mode: 'auto', name: 'ls-old', prompt: 'LSA hello' });
console.log(`start ferret on OLD: ${a.status} ${a.text.slice(0, 120)}`);
await waitFor(() => seen.some(s => s.at >= aAt && s.stream && s.tools > 0), 120_000);
await sleep(5000);
analyse('OLD ferret', aAt);
const stopped = await stopDaemon('SIGTERM');
console.log(`## SWAP: old stopped (${JSON.stringify(stopped).slice(0, 60)})`);
useBuild(cbNew);
const up2 = await startDaemon('ls-new', NEW);
console.log(`new daemon ready ${up2.ready} in ${up2.ms} ms; version ${show(F(NEW, ['--version']))}`);
const g2 = await call('GET', '/v1/lessons/global');
const textNew = String((g2.json as { text?: string } | undefined)?.text ?? '');
console.log(`GET global (NEW): ${g2.status}; text byte-identical to the one saved on OLD: ${textNew === TEXT}; ${textNew.length} chars`);
console.log(`fy lesson global (NEW): ${show(F(NEW, ['lesson', 'global']))}`);
const bAt = Date.now();
const b = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: rtName, mode: 'auto', name: 'ls-new', prompt: 'LSB hello' });
console.log(`start ferret on NEW: ${b.status} ${b.text.slice(0, 120)}`);
await waitFor(() => seen.some(s => s.at >= bAt && s.stream && s.tools > 0), 120_000);
await sleep(5000);
analyse('NEW ferret', bAt);
const cAt = Date.now();
const c = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: rtName, mode: 'auto', name: 'ls-new2', prompt: 'LSC hello' });
await waitFor(() => seen.some(s => s.at >= cAt && s.stream && s.tools > 0), 120_000);
await sleep(4000);
analyse('NEW ferret 2', cAt);
server.stop(true);
await stopDaemon('SIGTERM');
process.exit(0);
