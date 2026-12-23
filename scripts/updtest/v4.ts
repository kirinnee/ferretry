/**
 * v4.ts <v4|v5> <treeKey for the working folder> — real Claude Code (UT_CC_BIN) at a made-up /v1/messages server, a daemon on its own home and port, no login of a person.
 *   v4 = the RELEASE's own binaries (UT_CBIN names the folder with fy and fyd; commands: fy start / fy send / fy stop orphan / fy resume)
 *   v5 = a compiled 5.0 build (UT_CBIN_NEW; commands through the daemon's API as swap.ts does)
 * Rows: (1) five starts, each first message arrives once; (2) a message in mid-turn while a tool call of about 30 s runs: arrives once, taken in;
 * (3) stop, then resume: same conversation (the history is in the request) and same model; (4) `fy signal done` from the ferret's own shell.
 */
import { chmodSync, existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, PROJ, call, envFor, fy, prepWorld, say, sleep, startDaemon, stopDaemon, U, URL as DAEMON_URL } from './lib.ts';

const MODE = process.argv[2] === 'v4' ? 'v4' : 'v5';
const TREE = process.argv[3] ?? '';
const cb = (process.env.UT_CBIN ?? process.env.UT_CBIN_NEW) as string;
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const PORT = process.env.UT_PORT ?? '?';
const SLOWSEC = Number(process.env.UT_SLOWSEC ?? '30');
const REPLY = 'SYNTHETIC-REPLY-V4';
interface Seen { at: number; stream: boolean; model: string; lastUser: string; hasConv: Record<string, boolean>; toolResult: boolean; tools: number; firstMarks: string[]; hasPath: boolean }
const pathOf: Record<string, string> = {};
const seen: Seen[] = [];
const MARKS = ['five-1', 'five-2', 'five-3', 'five-4', 'five-5', 'hi-B', 'MID-1', 'hi-C', 'again-C', 'hi-D', 'SLOW-DONE'];
const handedTool: Record<string, number> = {};
let toolResultD = 0;
let toolResultB = 0;
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text) as { stream?: boolean; model?: string; messages?: unknown[] }; } catch { return {} as { stream?: boolean; model?: string; messages?: unknown[] }; } })();
    const messages = JSON.stringify(body.messages ?? []);
    const lastUser = JSON.stringify([...(body.messages ?? [])].reverse().find(m => (m as { role?: string }).role === 'user') ?? '');
    const hasConv: Record<string, boolean> = {};
    for (const m of MARKS) hasConv[m] = messages.includes(m);
    const toolResult = lastUser.includes('tool_result');
    if (process.env.UT_DEBUG !== '0') console.log(`[req] stream=${body.stream === true} model=${body.model} tools=${(body as { tools?: unknown[] }).tools?.length ?? 0} lastUser=${lastUser.replace(/\\n/g, ' ').replace(/"cache_control":\{[^}]*\}/g, '').slice(0, 220)}`);
    const tools = (body as { tools?: unknown[] }).tools?.length ?? 0;
    // the first message of a ferret is a FILE it is told to read (turns/turn-001.md): read the same file here
    const hasAssistant = ((body.messages ?? []) as { role?: string }[]).some(m => m.role === 'assistant');
    const pathM = messages.match(/\/[A-Za-z0-9_.\/-]*\/turns\/turn-\d+\.md/);
    let fileText = '';
    if (pathM !== null && tools > 0 && !toolResult && !hasAssistant) { try { fileText = readFileSync(pathM[0], 'utf8'); } catch { fileText = ''; } }
    const lastPathM = lastUser.match(/\/[A-Za-z0-9_.\/-]*\/turns\/turn-\d+\.md/);
    let fileText2 = '';
    if (lastPathM !== null && tools > 0 && !toolResult) { try { fileText2 = readFileSync(lastPathM[0], 'utf8'); } catch { fileText2 = ''; } }
    const firstMarks = MARKS.filter(m => fileText.includes(m) || fileText2.includes(m));
    if (pathM !== null && !hasAssistant) for (const m of firstMarks) pathOf[m] ??= pathM[0];
    const hasPath = Object.values(pathOf).some(p => messages.includes(p));
    seen.push({ at: Date.now(), stream: body.stream === true, model: String(body.model ?? '(none)'), lastUser, hasConv, toolResult, tools, firstMarks, hasPath });
    if (toolResult) {
      const tr = lastUser.replace(/\\n/g, ' ').replace(/"cache_control":\{[^}]*\}/g, '').slice(0, 900);
      console.log(`[tool result seen by the model] ${tr}`);
      if (lastUser.includes('SLOW-DONE')) toolResultB = Date.now();
      if (lastUser.includes('FY_HOME') || lastUser.includes('row 4 done')) { toolResultD = Date.now(); console.log(`[row 4 tool result, full] ${lastUser.replace(/\\n/g, ' ').replace(/"cache_control":\{[^}]*\}/g, '').slice(0, 2500)}`); }
    }
    const want = (mark: string): boolean => body.stream === true && !toolResult && tools > 0 && (firstMarks.includes(mark) || lastUser.includes(mark)) && handedTool[mark] === undefined;
    const message = { id: `msg_${seen.length}`, type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json({ ...message, content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn' });
    const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }]];
    let command = '';
    if (want('hi-B')) { handedTool['hi-B'] = Date.now(); command = `echo SLOW-START; sleep ${SLOWSEC}; echo SLOW-DONE`; }
    else if (want('hi-D')) {
      handedTool['hi-D'] = Date.now();
      command = `${MODE === 'v4' ? '' : '{ '}date +%T.%N; echo "FY_HOME=$FY_HOME"; if [ -n "\${FY_URL:-}" ]; then echo "FY_URL=$FY_URL"; else echo FY_URL=not-set; fi; if [ -n "\${FY_SESSION_TOKEN:-}" ]; then echo FY_SESSION_TOKEN=set; else echo FY_SESSION_TOKEN=not-set; fi; echo "COMMAND_V_FY=$(command -v fy)"; ${process.env.UT_ROW4 === 'named' ? `FY_HOME=${HOME} FY_URL=http://127.0.0.1:${PORT} fy signal done "row 4 done, home and address named" 2>&1; echo "SIGNAL_NAMED_EXIT=$?"; ` : ''}fy signal done "row 4 done" 2>&1; echo "SIGNAL_EXIT=$?"; echo "-- again with the address spelled out:"; FY_URL=http://127.0.0.1:${PORT} fy signal done "row 4 done, address given" 2>&1; echo "SIGNAL2_EXIT=$?"; date +%T.%N${MODE === 'v4' ? '' : ` ; } >> ${process.env.UT_ROOT}/row4-shell.txt 2>&1`}`;
    }
    if (command !== '') {
      ev.push(
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${seen.length}`, name: 'Bash', input: {} } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'row tool call', timeout: 120000 }) } }],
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
rmSync(join(BIN, 'fy'), { force: true });
symlinkSync(join(cb, 'fy'), join(BIN, 'fy'));

const F = (args: string[], input?: string) => fy(TREE, args, input);
const show = (r: { code: number; out: string; err: string }): string => (r.out + ' ' + r.err).replace(/\s+/g, ' ').slice(0, 260);

// ---- the daemon
const bootV4 = async (tag: string): Promise<boolean> => {
  const log = join(U, 'logs', `${tag}-${Date.now()}.daemon.log`);
  const { openSync, closeSync, mkdirSync } = await import('node:fs');
  mkdirSync(join(U, 'logs'), { recursive: true });
  const fd = openSync(log, 'w');
  const child = Bun.spawn(['setsid', join(cb, 'fyd'), '--port', PORT], { cwd: PROJ, env: { ...envFor(), FY_CLAUDE_BIN: join(BIN, 'claude') }, stdin: 'ignore', stdout: fd, stderr: fd });
  child.unref();
  closeSync(fd);
  writeFileSync(join(U, 'daemon.pid'), `${child.pid}\n`);
  say(`started the v4 fyd as pid ${child.pid}; log ${log}`);
  for (let i = 0; i < 40; i++) {
    if (/ready — serving/.test(existsSync(log) ? readFileSync(log, 'utf8') : '')) { await sleep(1500); return true; }
    if (!existsSync(`/proc/${child.pid}`)) { console.log(`daemon exited: ${readFileSync(log, 'utf8').slice(-600)}`); return false; }
    await sleep(1000);
  }
  return false;
};
if (MODE === 'v4') { if (!(await bootV4('v4-1'))) { console.log('DAEMON DID NOT START'); process.exit(2); } }
else { process.env.UT_CBIN = cb; const up = await startDaemon('v5-1', TREE); if (!up.ready) { console.log('DAEMON DID NOT START'); process.exit(2); } }
console.log(`daemon version: ${show(F(['--version']))}; status: ${show(F(['daemon', 'status']))}`);

// ---- a login and a runtime on the made-up server (deepseek preset, made-up key set by name, never printed)
console.log(`secret set -> ${F(['secret', 'set', 'DEEPSEEK_API_KEY'], `sk-made-up-${crypto.randomUUID()}`).code}`);
const la = F(['login', 'add', 'deepseek', '--id', 'l-deepseek', ...(MODE === 'v5' ? ['--yes'] : []), '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`]);
console.log(`login add -> ${la.code}: ${show(la)}`);
const lt = F(['login', 'test', 'l-deepseek']);
console.log(`login test -> ${lt.code}: ${show(lt)}`);
if (MODE === 'v4') {
  const instrFile = join(process.env.UT_ROOT ?? '/tmp', 'instr.md');
  writeFileSync(instrFile, 'Answer briefly.\n');
  const c1 = F(['component', 'add', 'instructions/main', '--file', instrFile, '--yes']); console.log(`component add -> ${c1.code}: ${show(c1)}`);
  const c2 = F(['profile', 'build', 'p1', '--layer', 'instructions/main', '--yes']); console.log(`profile build -> ${c2.code}: ${show(c2)}`);
  const ra = F(['runtime', 'add', 'v4rt', '--credential', 'l-deepseek', '--profile', 'p1', '--agent', '--yes']); console.log(`runtime add (v4) -> ${ra.code}: ${show(ra)}`);
}
const rtsText = F(['runtimes']);
console.log(`fy runtimes -> ${rtsText.code}: ${(rtsText.out + rtsText.err).replace(/\s+/g, ' ').slice(0, 700)}`);
const rtName = MODE === 'v4' ? 'v4rt' : ((rtsText.out + ' ' + rtsText.err).match(/\bl-deepseek[A-Za-z0-9._-]*/) ?? ['l-deepseek'])[0];
console.log(`runtime used: ${rtName}`);

const evTail = (id: string, n = 6): string => { try { const t = readFileSync(join(HOME, 'state', 'sessions', id, 'events.jsonl'), 'utf8').trim().split('\n').slice(-n); return t.map(l => { const j = JSON.parse(l) as { time: string; type: string; data?: { to?: unknown; reason?: unknown } }; return `${j.time.slice(11, 19)} ${j.type}${j.data?.to !== undefined ? '→' + String(j.data.to) : ''}${j.data?.reason !== undefined ? ' (' + String(j.data.reason).slice(0, 50) + ')' : ''}`; }).join(' | '); } catch (e) { return `(no events: ${String(e).slice(0, 60)})`; } };
const idOf = (r: { out: string; err: string }): string => ((r.out + ' ' + r.err).match(/\b[a-z0-9]{8}-[0-9a-f]{8}\b/) ?? [''])[0];
const start = async (name: string, prompt: string): Promise<{ id: string; line: string }> => {
  if (MODE === 'v4') { const r = F(['start', '--agent', rtName, '--mode', 'auto', '--name', name, prompt]); return { id: idOf(r), line: `${r.code}: ${show(r)}` }; }
  const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: rtName, mode: 'auto', name, prompt });
  return { id: String(r.json?.id ?? ''), line: `${r.status}: ${r.text.slice(0, 160)}` };
};
const stopF = async (id: string): Promise<string> => {
  if (MODE === 'v4') { const r = F(['stop', 'orphan', id, '--yes']); return `${r.code}: ${show(r)}`; }
  const r = await call('POST', `/v1/ferrets/${id}/stop`, {}); return `${r.status}`;
};
const resumeF = async (id: string, msg: string): Promise<string> => {
  if (MODE === 'v4') { const r = F(['resume', id, msg]); return `${r.code}: ${show(r)}`; }
  const r = await call('POST', `/v1/ferrets/${id}/resume`, {}); await sleep(6000); const s = F(['send', id, msg]); return `${r.status}; send ${s.code}`;
};
const waitFor = async (pred: () => boolean, ms: number): Promise<boolean> => { const t = Date.now() + ms; while (Date.now() < t) { if (pred()) return true; await sleep(250); } return pred(); };
const arrivals = (mark: string, from = 0): number => seen.filter(s => s.at >= from && s.stream && s.tools > 0 && (s.firstMarks.includes(mark) || s.lastUser.includes(mark))).length;

// ---- row 1: five starts, each message once
console.log('\n== ROW 1: five starts, each first message once');
const r1: string[] = [];
for (let k = 1; k <= 5; k++) {
  const at = Date.now();
  const s = await start(`row1-${k}`, `five-${k} hello`);
  await waitFor(() => arrivals(`five-${k}`, at) > 0, 60_000);
  await sleep(3000);
  const n = arrivals(`five-${k}`, at);
  r1.push(`${k}: start ${s.line.slice(0, 90)} | arrived ${n}x ${n === 1 ? 'OK' : 'NOT ONCE'}; model ${seen.filter(x => x.at >= at && x.stream).map(x => x.model)[0] ?? '(none)'}`);
  console.log(`  five-${k}: id ${s.id || '(none)'} arrived ${n}x`);
}
console.log(`ROW 1 RESULT:\n  ${r1.join('\n  ')}`);

// ---- row 2: a message while a tool call of about SLOWSEC s runs
console.log(`\n== ROW 2: a message in mid-turn, while a tool call of about ${SLOWSEC} s runs`);
const atB = Date.now();
const b = await start('row2', 'hi-B hello');
console.log(`  start: id ${b.id || '(none)'} ${b.line.slice(0, 120)}`);
const gotTool = await waitFor(() => handedTool['hi-B'] !== undefined, 60_000);
await sleep(7000);
const sentAt = Date.now();
const sb = F(['send', b.id, 'MID-1 please note this']);
console.log(`  sent MID-1 ${Math.round((sentAt - (handedTool['hi-B'] ?? sentAt)) / 1000)} s after the tool call was handed out (tool asked: ${gotTool}); send -> ${sb.code}: ${show(sb)}`);
await waitFor(() => arrivals('MID-1', sentAt) > 0, SLOWSEC * 1000 + 60_000);
await sleep(8000);
const arr = seen.filter(s => s.at >= sentAt && s.stream && s.tools > 0 && s.lastUser.includes('MID-1'));
console.log(`ROW 2 RESULT: MID-1 reached the model ${arr.length}x (once = ${arr.length === 1}); first at +${arr[0] === undefined ? 'never' : Math.round((arr[0].at - sentAt) / 1000) + ' s'} after the send; the tool call ended at +${toolResultB === 0 ? 'never seen' : Math.round((toolResultB - sentAt) / 1000) + ' s'} after the send; it came ${arr[0]?.toolResult ? 'WITH the tool result' : 'as its own request'}`);
console.log(`  queue of the ferret: ${show(F(['queue', b.id]))}`);

// ---- row 3: stop, then resume
console.log('\n== ROW 3: stop, then resume: same conversation, same model');
const atC = Date.now();
const c = await start('row3', 'hi-C hello');
await waitFor(() => arrivals('hi-C', atC) > 0, 60_000);
await sleep(5000);
const modelBefore = seen.filter(s => s.at >= atC && s.stream).map(s => s.model).pop() ?? '(none)';
console.log(`  stop -> ${await stopF(c.id)}`);
await sleep(3000);
const atR = Date.now();
console.log(`  resume -> ${await resumeF(c.id, 'again-C hello again')}`);
await waitFor(() => arrivals('again-C', atR) > 0, 60_000);
await sleep(4000);
const after = seen.filter(s => s.at >= atR && s.stream && s.tools > 0 && s.lastUser.includes('again-C'));
console.log(`  row 3 ferret events: ${evTail(c.id, 9)}; fy queue: ${show(F(['queue', c.id]))}`);
console.log(`ROW 3 RESULT: before the stop the model asked ${modelBefore}; after the resume ${after[0]?.model ?? '(no request)'} (same: ${after[0]?.model === modelBefore}); the request after the resume carries the first message of the ferret (its turn file ${pathOf['hi-C'] === undefined ? '(not seen)' : pathOf['hi-C'].split('/').slice(-3).join('/')}) in its history: ${after[0]?.hasPath ?? false}; again-C arrived ${after.length}x`);

// ---- row 4: fy signal done from the ferret's shell
console.log('\n== ROW 4: fy signal done from the ferret\'s own shell');
const atD = Date.now();
const d = await start('row4', 'hi-D hello');
await waitFor(() => handedTool['hi-D'] !== undefined, 60_000);
await sleep(25_000);
const stD25 = F(['status', d.id]);
console.log(`  row 4 ferret events so far: ${evTail(d.id)}`);
const gotD = await waitFor(() => toolResultD > 0, 150_000);
const stD = F(['status', d.id]);
console.log(`  25 s after the tool call the ferret's status was: ${show(stD25)}; the model got the shell's result: ${gotD}${gotD ? ` after ${Math.round((toolResultD - atD) / 1000)} s` : ' (not within 175 s)'}`);
console.log(`  the ferret's own shell wrote (row4-shell.txt): ${(existsSync(join(process.env.UT_ROOT ?? '', 'row4-shell.txt')) ? readFileSync(join(process.env.UT_ROOT ?? '', 'row4-shell.txt'), 'utf8') : '(nothing written)').replace(/\n/g, ' | ')}`);
console.log(`  row 4 ferret events at the end: ${evTail(d.id)}; fy queue: ${show(F(['queue', d.id]))}`);
console.log(`ROW 4 RESULT: tool call handed out ${handedTool['hi-D'] !== undefined}; the ferret's status afterwards -> ${show(stD)}`);
console.log(`  (the ferret's own shell printed FY_HOME, FY_URL, token set/not, the exit codes: see the '[tool result seen by the model]' lines above; ${Math.round((Date.now() - atD) / 1000)} s since start)`);

endAll();
function endAll(): void { server.stop(true); }
await stopDaemon('SIGTERM');
process.exit(0);
