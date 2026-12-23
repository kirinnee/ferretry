/**
 * cc.ts <tree> — S17 for the REAL Claude Code program (public package, own folder, e.g. 2.1.353) whose address is a made-up server that speaks
 * /v1/messages; a MiniMax runtime runs the same program with another address, so this is "the Claude Code program, address of a made-up server".
 * NO login: a key this script invents. UT_LOOP starts one after the other (default 20), each with the first words 'hi'.
 * Per start: arrived exactly once (the typed first turn is in the transcript once), turn ran (the made-up reply is in the transcript),
 * and the clock from pane start to the prompt drawn. Anything the program asks at its first start (theme, trust, key) is written down with the
 * pane text. Run inside a run folder (UT_ROOT) by run-claude-proof.sh. UT_CC_BIN names the installed program.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, PROJ, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon, TREES } from './lib.ts';

const tree = process.argv[2] ?? '';
if (tree === '' || !existsSync(TREES[tree] as string)) throw new Error(`usage: cc.ts <treeKey>; no worktree for '${tree}'`);
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
if (!existsSync(ccBin)) throw new Error(`the Claude Code program is missing: ${ccBin}`);
const loopN = Number(process.env.UT_LOOP ?? '20');
const REPLY = 'SYNTHETIC-REPLY-HI-CC';
const KEY = `made-up-key-${crypto.randomUUID()}`;

// ── the made-up model server: /v1/messages (stream and not), everything else a small JSON
const requestTimes: number[] = [];
const requests: { path: string; stream: boolean; text: string }[] = [];
const model = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'POST') return new Response('{}', { headers: { 'content-type': 'application/json' } });
    const body = (await request.json().catch(() => ({}))) as { stream?: boolean; messages?: unknown[]; model?: string };
    const stream = body.stream === true;
    requests.push({ path: url.pathname, stream, text: JSON.stringify(body.messages ?? []).slice(0, 4000) });
    requestTimes.push(Date.now());
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const id = `msg_${requests.length}`;
    const message = { id, type: 'message', role: 'assistant', model: body.model ?? 'fake-model', content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (!stream) return Response.json(message);
    const events: [string, unknown][] = [
      ['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }],
      ['message_stop', { type: 'message_stop' }],
    ];
    return new Response(events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  },
});
say(`made-up /v1/messages server on 127.0.0.1:${model.port}; real program ${ccBin}`);

prepWorld();
// the real program replaces the stand-in prepWorld put first on PATH
rmSync(join(BIN, 'claude'), { force: true });
symlinkSync(ccBin, join(BIN, 'claude'));
if (process.env.UT_SH !== 'dash') {
  const bash = Bun.which('bash');
  if (bash !== null && !existsSync(join(BIN, 'sh'))) symlinkSync(bash, join(BIN, 'sh'));
}
chmodSync(join(BIN, 'claude'), 0o755);
const ver = Bun.spawnSync([join(BIN, 'claude'), '--version'], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString().trim();
say(`program: ${ver}; sh=${process.env.UT_SH === 'dash' ? 'the server own sh (dash)' : 'bash'}; port ${process.env.UT_PORT ?? '7491'}`);

// ── what the program asks at its first start: every pane text, with the time (peek.log), and the per-pane clock
const peekFile = join(process.env.UT_ROOT ?? '.', 'peek.log');
let peeking = true;
const seen = new Set<string>();
const paneTimes = new Map<string, { first: number; ready?: number; typed?: number; dead?: number }>();
const peek = (async (): Promise<void> => {
  while (peeking) {
    const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
    for (const sock of socks) {
      const panes = Bun.spawnSync(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index} #{pane_pid} #{pane_current_command}'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
      for (const p of panes) {
        const target = p.split(' ')[0] ?? '';
        const shot = Bun.spawnSync(['tmux', '-S', sock, 'capture-pane', '-p', '-t', target], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().replace(/\n+$/u, '');
        const now = Date.now();
        const pt = paneTimes.get(target) ?? { first: now };
        paneTimes.set(target, pt);
        if (pt.ready === undefined && /❯|Try "|\? for shortcuts|bypass permissions/u.test(shot)) pt.ready = now;
        if (pt.typed === undefined && /Read the file .*turn-\d+\.md/su.test(shot)) pt.typed = now;
        if (pt.dead === undefined && /Pane is dead/u.test(shot)) pt.dead = now;
        const key = target + shot;
        if (!seen.has(key)) {
          seen.add(key);
          writeFileSync(peekFile, `\n--- ${new Date().toISOString()} ${target} ${p}\n${shot}\n`, { flag: 'a' });
        }
      }
    }
    await sleep(150);
  }
})();

const up = await startDaemon('cc', tree);
if (!up.ready) {
  say(`DAEMON DID NOT START: see ${up.log}`);
  process.exit(2);
}
// a login that carries the made-up key and the made-up address (the way a MiniMax runtime does), a runtime on it
let r = fy(tree, ['secret', 'set', 'CC_MADE_UP_KEY'], KEY);
say(`secret set -> ${r.code}`);
r = fy(tree, ['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']);
say(`runtime link claude-code (a profile to build on) -> ${r.code}`);
r = fy(tree, ['login', 'add', 'claude-code', '--id', 'cc-env', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:CC_MADE_UP_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${model.port}`]);
say(`login add cc-env -> ${r.code} ${(r.out + r.err).replace(/\s+/gu, ' ').slice(0, 200)}`);
// adding the login made its runtime, named after it (cc-env)
await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
const rts = fy(tree, ['runtime', 'ls']);
say(`runtimes:\n${rts.out.trim().slice(0, 600)}`);

const transcriptText = (id: string): string => fy(tree, ['transcript', id, '--json', '--limit', '60']).out;
const starts: { n: number; reqAt: number; ms: number; status: string; replied: boolean; once: number; ok: boolean }[] = [];
for (let k = 1; k <= loopN; k++) {
  const t0 = Date.now();
  const res = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'cc-env', name: `CcLoop${k}`, prompt: 'hi' });
  const ms = Date.now() - t0;
  const id = String(res.json?.id ?? '');
  let replied = false;
  let once = 0;
  if (res.status < 300 && id !== '') {
    for (let i = 0; i < 60 && !replied; i++) {
      const t = transcriptText(id);
      replied = t.includes(REPLY);
      once = t.split('turn-001.md').length - 1;
      if (!replied) await sleep(500);
    }
    await call('POST', `/v1/ferrets/${id}/stop`, {});
  }
  starts.push({ n: k, reqAt: t0, ok: replied, ms, status: res.status < 300 ? `HTTP ${res.status}` : `HTTP ${res.status} ${res.text.slice(0, 120)}`, replied, once });
  say(`start ${k}/${loopN}: ${replied ? 'turn ran' : 'MISS'} arrived ${once}x, answered in ${ms} ms (${res.status})`);
  await sleep(300);
}
peeking = false;
await peek;
const panes = [...paneTimes.entries()].map(([name, t]) => ({ name, ...t })).sort((a, b) => a.first - b.first);
const missed = starts.filter(x => !x.replied || x.once !== 1);
console.log(`\nCLAUDE CODE PROGRAM, ADDRESS OF A MADE-UP SERVER (${ver}) ON TREE ${tree}: ${loopN} starts, ${missed.length} not "arrived exactly once and turn ran"`);
console.log('start | result | arrived (count) | request->answer ms | pane first seen -> prompt drawn ms | pane -> dead ms');
starts.forEach((st, i) => {
  const p = panes[i];
  console.log(`${st.n} | ${st.replied && st.once === 1 ? 'OK' : st.replied ? `turn ran, arrived ${st.once}x` : `MISS ${st.status}`} | ${st.once} | ${st.ms} | ${p === undefined ? '-' : p.ready === undefined ? 'never' : p.ready - p.first} | ${p?.dead === undefined || p === undefined ? '-' : p.dead - p.first}`);
});
const slow = panes.map(p => (p.ready === undefined ? Number.POSITIVE_INFINITY : p.ready - p.first)).sort((a, b) => b - a).slice(0, 5);
console.log(`SLOWEST FIVE panes to prompt (ms): ${slow.join(', ')}`);
const logFile = join(HOME, 'logs', 'fyd.log');
const hits = (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '').split('\n').filter(l => /did not get into its pane|could not be typed/iu.test(l));
console.log(`DAEMON LOG: ${hits.length} 'first turn did not get into its pane' line(s)`);
for (const l of hits.slice(0, 6)) console.log(l.slice(0, 500));
const asks = (existsSync(peekFile) ? readFileSync(peekFile, 'utf8') : '').split('\n--- ').filter(b => /theme|trust|Do you want|API key|Choose|Select|login|Login/iu.test(b)).slice(0, 3);
console.log(`PANES THAT ASKED SOMETHING (theme, trust, key, login): ${asks.length}`);
for (const b of asks) console.log(`--- ${b.slice(0, 700)}`);

  {
    // the line "typed and sent once ... nothing shows that it began": how often, and did the model server get a request in that start
    const lf = join(HOME, 'logs', 'fyd.log');
    const lines = (existsSync(lf) ? readFileSync(lf, 'utf8') : '').split('\n').filter(l => /typed and sent once|nothing shows that it began/iu.test(l));
    console.log(`\nLINE "typed and sent once ... nothing shows that it began; it was not sent again": ${lines.length} time(s) in ${starts.length} starts (${lf})`);
    for (const l of lines.slice(0, 10)) {
      const at = Date.parse(/"at":"([^"]+)"/u.exec(l)?.[1] ?? '');
      const win = starts.find(st => at >= st.reqAt - 200 && at <= st.reqAt + st.ms + 1500);
      const asked = win === undefined ? -1 : requestTimes.filter(t => t >= win.reqAt && t <= win.reqAt + win.ms + 8000).length;
      console.log(`  start ${win?.n ?? '?'}: start answered ${win?.status ?? '?'}, ${win?.ok ? 'reply in the transcript' : 'NO reply in the transcript'}, model-server requests during that start: ${asked < 0 ? '?' : asked}  | ${l.slice(0, 380)}`);
    }
  }
console.log(`MODEL SERVER saw ${requests.length} requests (${requests.filter(q => q.stream).length} streamed)`);
await stopDaemon('SIGTERM');
model.stop(true);
process.exit(missed.length === 0 ? 0 : 1);
