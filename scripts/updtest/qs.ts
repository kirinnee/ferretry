/**
 * qs.ts <oldTree> <newTree> — THREE MESSAGES WAITING IN THE QUEUE OF A WORKING FERRET OVER A DAEMON SWAP (OLD build -> NEW build, same folder).
 * Real Claude Code (UT_CC_BIN) at a made-up /v1/messages server. A ferret is handed a long tool call (UT_SLOWSEC s, default 150) so it is WORKING;
 * three messages (QMSG-1..3) are sent while it works; the daemon is swapped (SIGTERM old, start new); we wait until the model has seen the tool result
 * and the queue is empty; then: per message, how many user messages of the FINAL conversation point to its turn file, and in which order.
 */
import { existsSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, PROJ, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const OLD = process.argv[2] ?? '';
const NEW = process.argv[3] ?? '';
const cbOld = process.env.UT_CBIN_OLD as string;
const cbNew = process.env.UT_CBIN_NEW as string;
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const SLOWSEC = Number(process.env.UT_SLOWSEC ?? '4');
const REPLY = 'SYNTHETIC-REPLY-QS';
interface Seen { at: number; stream: boolean; model: string; tools: number; messages: { role?: string; content?: unknown }[] }
const seen: Seen[] = [];
let toolHanded = 0; let toolDone = 0; let rounds = 0;
const NR = Number(process.env.UT_ROUNDS ?? '40');
const flat = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (b?.type === 'text' ? String(b.text) : '')).join('\n') : '');
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text) as { stream?: boolean; model?: string; messages?: { role?: string; content?: unknown }[]; tools?: unknown[] }; } catch { return {}; } })() as { stream?: boolean; model?: string; messages?: { role?: string; content?: unknown }[]; tools?: unknown[] };
    const msgs = body.messages ?? [];
    const tools = body.tools?.length ?? 0;
    seen.push({ at: Date.now(), stream: body.stream === true, model: String(body.model ?? ''), tools, messages: msgs });
    const lastUser = [...msgs].reverse().find(m => m.role === 'user');
    const lastText = JSON.stringify(lastUser ?? '');
    const toolResult = lastText.includes('tool_result');
    const message = { id: `msg_${seen.length}`, type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json({ ...message, content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn' });
    if (toolResult && rounds >= NR && toolDone === 0) toolDone = Date.now();
    const hasAssistant = msgs.some(m => m.role === 'assistant');
    let command = '';
    if (tools > 0 && !toolResult && !hasAssistant && toolHanded === 0) { toolHanded = Date.now(); rounds = 1; command = `echo QS-R1; sleep ${SLOWSEC}`; }
    else if (tools > 0 && toolResult && rounds >= 1 && rounds < NR) { rounds++; command = `echo QS-R${rounds}; sleep ${SLOWSEC}`; }
    const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }]];
    if (command !== '') {
      ev.push(
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${seen.length}`, name: 'Bash', input: {} } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'long call', timeout: 120000 }) } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } }],
      );
    } else {
      ev.push(
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }],
      );
    }
    ev.push(['message_stop', { type: 'message_stop' }]);
    return new Response(ev.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  },
});
say(`made-up /v1/messages server on 127.0.0.1:${server.port}`);
prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
writeFileSync(join(BIN, 'claude'), `#!/bin/sh\nexec ${ccBin} "$@"\n`);
chmodSync(join(BIN, 'claude'), 0o755);
const F = (args: string[], input?: string) => fy(OLD, args, input);
const show = (r: { code: number; out: string; err: string }): string => (r.out + ' ' + r.err).replace(/\s+/g, ' ').slice(0, 300);
const useBuild = (cb: string): void => { process.env.UT_CBIN = cb; rmSync(join(BIN, 'fy'), { force: true }); symlinkSync(join(cb, 'fy'), join(BIN, 'fy')); };

useBuild(cbOld);
const up = await startDaemon('qs-old', OLD);
if (!up.ready) { console.log('OLD DAEMON DID NOT START'); process.exit(2); }
console.log(`old daemon: ${show(F(['--version']))}`);
if (process.env.UT_WORKON === '1') {
  const w = F(['plugin', 'on', 'board', '--no-restart']);
  console.log(`[Work ON before] plugin on board -> ${w.code}: ${show(w).slice(0, 160)}`);
  await stopDaemon('SIGTERM');
  const up2 = await startDaemon('qs-old2', OLD);
  console.log(`[Work ON before] daemon restarted ready=${up2.ready}; board status: ${show(F(['board', 'status'])).slice(0, 160)}`);
}
console.log(`secret set -> ${F(['secret', 'set', 'DEEPSEEK_API_KEY'], `sk-made-up-${crypto.randomUUID()}`).code}`);
const la = F(['login', 'add', 'deepseek', '--id', 'l-deepseek', '--yes', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`]);
console.log(`login add -> ${la.code}: ${show(la)}`);
const rtsText = F(['runtimes']);
const rtName = ((rtsText.out + ' ' + rtsText.err).match(/\bl-deepseek[A-Za-z0-9._-]*/) ?? ['l-deepseek'])[0];
console.log(`runtime used: ${rtName}`);
const st = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: rtName, mode: 'auto', name: 'qs', prompt: 'QS hello, run your tool' });
const id = String(st.json?.id ?? '');
console.log(`start: ${st.status} id ${id || '(none)'} ${st.text.slice(0, 140)}`);
const waitFor = async (pred: () => boolean, ms: number): Promise<boolean> => { const t = Date.now() + ms; while (Date.now() < t) { if (pred()) return true; await sleep(250); } return pred(); };
const gotTool = await waitFor(() => toolHanded > 0, 120_000);
console.log(`the long tool call (${SLOWSEC} s) handed out: ${gotTool}`);
await sleep(8000);
const sentAt: number[] = [];
for (let k = 1; k <= 3; k++) { const r = F(['send', id, `QMSG-${k} please note this, number ${k}`]); sentAt.push(Date.now()); console.log(`sent QMSG-${k} at +${Math.round((Date.now() - toolHanded) / 1000)} s after the tool call: ${r.code}: ${show(r)}`); await sleep(1500); }
const qBefore = show(F(['queue', id]));
console.log(`queue BEFORE the swap: ${qBefore}`);
console.log(`ferret state before the swap: ${show(F(['status', id]))}`);
const t0 = Date.now();
const stopped = await stopDaemon('SIGTERM');
console.log(`## SWAP: old daemon stopped (${JSON.stringify(stopped).slice(0, 80)}) at +${Math.round((Date.now() - toolHanded) / 1000)} s after the tool call`);
useBuild(cbNew);
const up2 = await startDaemon('qs-new', NEW);
console.log(`new daemon ready ${up2.ready} in ${up2.ms} ms; version ${show(fy(NEW, ['--version']))}`);
console.log(`queue right AFTER the swap: ${show(fy(NEW, ['queue', id]))}`);
console.log(`ferret state right after the swap: ${show(fy(NEW, ['status', id]))}`);
await waitFor(() => toolDone > 0, NR * (SLOWSEC + 4) * 1000 + 120_000);
console.log(`the model saw the tool result at +${toolDone === 0 ? 'never' : Math.round((toolDone - toolHanded) / 1000) + ' s'}`);
// wait until the queue is empty and nothing new arrives for 40 s
let lastN = -1; let lastAt = Date.now();
for (let i = 0; i < 240; i++) { await sleep(1000); const n = seen.length; if (n !== lastN) { lastN = n; lastAt = Date.now(); } if (Date.now() - lastAt > 40_000 && toolDone > 0) break; }
console.log(`queue at the end: ${show(fy(NEW, ['queue', id]))}`);
console.log(`ferret state at the end: ${show(fy(NEW, ['status', id]))}`);
// ---- analysis: which turn file carries which marker
const turnsDir = join(HOME, 'state', 'ferrets', 'sessions', id, 'turns');
const fileOf: Record<string, string> = {};
if (existsSync(turnsDir)) for (const f of readdirSync(turnsDir)) { const t = readFileSync(join(turnsDir, f), 'utf8'); console.log(`  turn file ${f}: ${t.replace(/\s+/g, ' ').slice(0, 400)}`); for (const k of [1, 2, 3]) if (t.includes(`QMSG-${k}`)) fileOf[`QMSG-${k}`] = f; }
const finals = seen.filter(s => s.stream && s.tools > 0);
const final = finals[finals.length - 1];
console.log(`model requests: ${seen.length} (main ${finals.length}); models: ${[...new Set(seen.map(s => s.model))].join(',')}`);
const posOf = (mk: string): number[] => { const out: number[] = []; if (final === undefined) return out; final.messages.forEach((m, i) => { if (JSON.stringify(m.content).includes(mk + ' please')) out.push(i); }); return out; };
const first = (mk: string): string => { const f = finals.find(s => JSON.stringify(s.messages).includes(mk + ' please')); return f === undefined ? 'never' : `+${Math.round((f.at - toolHanded) / 1000)} s`; };
const res: string[] = [];
const idx: number[] = [];
for (const k of [1, 2, 3]) { const mk = `QMSG-${k}`; const p = posOf(mk); idx.push(p[0] ?? -1); res.push(`${mk}: messages of the final conversation holding its text: ${p.length} at index ${p.join(',') || '-'}; first seen by the model ${first(mk)}`); }
console.log(`ROW RESULT:\n  ${res.join('\n  ')}`);
const ordered = idx.every(i => i >= 0) && idx[0]! < idx[1]! && idx[1]! < idx[2]!;
const once = [1, 2, 3].every(k => posOf(`QMSG-${k}`).length === 1);
console.log(`  each exactly once: ${once}; in order 1,2,3: ${ordered}`);
// does the number of times the model was ASKED with a not-yet-seen message ever repeat one? (a repeat = same file in two separate user messages) is covered by 'exactly once' above
server.stop(true);
await stopDaemon('SIGTERM');
process.exit(0);
