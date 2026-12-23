/**
 * revive.ts <tree> <kill|term> — 3 REAL Claude Code ferrets working on a long call (made-up server holds the answer for LONGMS), NO stop and NO resume by this rig;
 * then the daemon's OWN pid only gets SIGKILL (kill) or SIGTERM (term), and is started again on the same home. Watched 120 s: state of each ferret at 0/5/15/30/60/120 s,
 * whether the pane's program still lives, whether the long call ends (answer delivered or client gone), and whether a new message gets its answer.
 */
import { chmodSync, existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, PROJ, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon, TREES } from './lib.ts';

const tree = process.argv[2] ?? '';
const how = (process.argv[3] ?? '') as 'kill' | 'term';
if (tree === '' || !existsSync(TREES[tree] as string) || !['kill', 'term'].includes(how)) throw new Error('usage: revive.ts <tree> kill|term');
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const LONGMS = Number(process.env.UT_LONGMS ?? '100000');
const REPLY = 'SYNTHETIC-REPLY-REVIVE';
let longStarted = 0;
let longDone = 0;
let longCancelled = 0;
const model = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'POST') return new Response('{}', { headers: { 'content-type': 'application/json' } });
    const raw = await request.text();
    const body = JSON.parse(raw || '{}') as { stream?: boolean; model?: string };
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model ?? 'fake-model', content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json(message);
    const head = `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { ...message, content: [], stop_reason: null } })}\n\n`;
    const tail = [['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }], ['message_stop', { type: 'message_stop' }]].map(([n, d]) => `event: ${n as string}\ndata: ${JSON.stringify(d)}\n\n`).join('');
    // only the LAST message of the conversation decides (the history keeps the word, so the later messages must not be slow)
    const msgs = ((JSON.parse(raw || '{}') as { messages?: { content?: unknown }[] }).messages ?? []);
    const lastText = JSON.stringify(msgs[msgs.length - 1]?.content ?? '');
    const long = lastText.includes('LONGCALL') && !String(body.model ?? '').includes('haiku');
    if (!long) return new Response(head + tail, { headers: { 'content-type': 'text/event-stream' } });
    longStarted += 1;
    const enc = new TextEncoder();
    let timer: ReturnType<typeof setTimeout> | undefined;
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(enc.encode(head)); timer = setTimeout(() => { try { controller.enqueue(enc.encode(tail)); controller.close(); longDone += 1; } catch { longCancelled += 1; } }, LONGMS); },
      cancel() { longCancelled += 1; if (timer !== undefined) clearTimeout(timer); },
    }), { headers: { 'content-type': 'text/event-stream' } });
  },
});
prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
symlinkSync(ccBin, join(BIN, 'claude'));
chmodSync(join(BIN, 'claude'), 0o755);
let up = await startDaemon('rev1', tree);
if (!up.ready) { say('DAEMON DID NOT START'); process.exit(2); }
fy(tree, ['secret', 'set', 'REV_KEY'], `made-up-${crypto.randomUUID()}`);
fy(tree, ['runtime', 'link', 'claude-code', '--yes', '--name', 'rev-host']);
const la = fy(tree, ['login', 'add', 'claude-code', '--id', 'rev-env', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:REV_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${model.port}`]);
say(`login add rev-env -> ${la.code}`);
await call('POST', '/v1/config/confirm', {}).catch(() => undefined);

const stateOf = async (id: string): Promise<string> => { const res = await call('GET', `/v1/ferrets/${id}`); const j = res.json as Record<string, unknown> | undefined; const o = (j?.ferret ?? j) as Record<string, unknown> | undefined; return res.status !== 200 ? `HTTP ${res.status}` : String(o?.status ?? o?.state ?? o?.phase ?? 'unknown'); };
const panes = (): { target: string; pid: number; cmd: string; dead: string }[] => {
  const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
  const out: { target: string; pid: number; cmd: string; dead: string }[] = [];
  for (const sock of socks) for (const line of Bun.spawnSync(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index} #{pane_pid} #{pane_current_command} #{pane_dead}'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '')) { const [target, pid, cmd, dead] = line.split(' '); out.push({ target: target ?? '', pid: Number(pid), cmd: cmd ?? '', dead: dead ?? '' }); }
  return out;
};
const programs = (): number => Bun.spawnSync(['sh', '-c', `ps -eo pid,args | grep -c '[c]laude-code/\\|[n]ode_modules/.bin/claude\\|[/]claude '`], { stdout: 'pipe' }).stdout.toString().trim() as unknown as number;

const ids: string[] = [];
for (let k = 1; k <= 3; k++) {
  const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'rev-env', name: `Rev${k}`, prompt: 'hi' });
  say(`start Rev${k}: HTTP ${r.status}`);
  if (r.json?.id) ids.push(String(r.json.id));
}
// the first (auto) turn only points at a file, so the long call is asked by a follow-up message once the first answer is in
for (const id of ids) { for (let i = 0; i < 60; i++) { if (fy(tree, ['transcript', id, '--json', '--limit', '60']).out.includes(REPLY)) break; await sleep(500); } }
for (const id of ids) fy(tree, ['send', id, 'LONGCALL please do the long thing']);
// wait until all 3 work (the long call is in flight on the made-up server)
let working = false;
for (let i = 0; i < 120 && !working; i++) {
  const st = await Promise.all(ids.map(stateOf));
  working = ids.length === 3 && st.every(s => s === 'working') && longStarted >= 3;
  if (!working) await sleep(1000);
}
const before = { states: await Promise.all(ids.map(stateOf)), panes: panes(), longStarted };
say(`BEFORE the ${how === 'kill' ? 'kill -9' : 'SIGTERM'}: all working=${working}; states ${before.states.join(',')}; long calls in flight on the made-up server ${longStarted}; panes ${before.panes.map(p => `${p.target}:${p.cmd}${p.dead === '1' ? '(dead)' : ''}`).join(' ')}`);
const claudePids = (): number[] => panes().map(p => p.pid).filter(p => p > 0);
const progBefore = claudePids();
const stopped = await stopDaemon(how === 'kill' ? 'SIGKILL' : 'SIGTERM');
say(`daemon pid ${stopped.pid} ${how === 'kill' ? 'SIGKILL' : 'SIGTERM'} (only its own pid): exited=${stopped.exited} after ${stopped.ms} ms`);
const afterStop = { panes: panes(), progAlive: progBefore.filter(p => existsSync(`/proc/${p}`)).length };
say(`the panes' own pids before: ${progBefore.join(',')}`);
say(`right after the stop: panes ${afterStop.panes.length} (${afterStop.panes.map(p => p.cmd).join(',')}); Claude Code processes alive ${afterStop.progAlive} of ${progBefore.length}; long calls still open on the server: ${longStarted - longDone - longCancelled}`);
up = await startDaemon('rev2', tree);
const tReady = Date.now();
say(`started again: ready=${up.ready} after ${up.ms} ms`);
const lines: string[] = [];
for (const at of [0, 5, 15, 30, 60, 120]) {
  const wait = tReady + at * 1000 - Date.now();
  if (wait > 0) await sleep(wait);
  const st = await Promise.all(ids.map(stateOf));
  const alive = progBefore.filter(p => existsSync(`/proc/${p}`)).length;
  const pn = panes();
  lines.push(`+${at}s: states ${st.join(',')} | Claude Code processes alive ${alive}/${progBefore.length} | panes ${pn.length} (${[...new Set(pn.map(p => p.cmd))].join(',')}) | long calls open ${longStarted - longDone - longCancelled}, ended with answer ${longDone}, client gone ${longCancelled}`);
  say(lines[lines.length - 1] as string);
}
// a new message to each ferret: is it answered?
const answers: string[] = [];
for (const id of ids) {
  const before = (fy(tree, ['transcript', id, '--json', '--limit', '200']).out.split(REPLY).length - 1);
  fy(tree, ['send', id, 'NEWMSG-after-restart please answer']);
  let got = -1;
  for (let i = 0; i < 40 && got < 0; i++) { await sleep(1000); const t = fy(tree, ['transcript', id, '--json', '--limit', '200']).out; if (t.includes('NEWMSG-after-restart') && t.split(REPLY).length - 1 > before) got = i + 1; }
  answers.push(`${id.slice(0, 12)}: ${got < 0 ? 'NO ANSWER in 40 s' : 'answered after ' + got + ' s'}; state ${await stateOf(id)}`);
}
console.log(`\nREVIVE (${how}) RESULT: before: all 3 working=${working}; long calls in flight ${longStarted}; Claude Code processes ${progBefore.length}`);
console.log(`  right after the stop: processes alive ${afterStop.progAlive}/${progBefore.length}`);
for (const l of lines) console.log(`  ${l}`);
for (const a of answers) console.log(`  new message -> ${a}`);
await stopDaemon('SIGTERM').catch(() => undefined);
model.stop(true);
process.exit(0);
