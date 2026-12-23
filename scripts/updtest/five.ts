/**
 * five.ts <tree> <codex|claude|strict> — FIVE MESSAGES IN A ROW to a real program (S17 for lizzette's count).
 * After the first turn ('hi', mode auto) is answered, five messages are sent with `fy send`, one after the other WITHOUT waiting for the
 * previous one: each must arrive exactly once, in order, and the time from sent to typed is measured per message (the made-up model server's
 * own clock: the moment the message first shows in a request; plus the pane's own text where there is a pane). Every model answer takes
 * UT_DELAY ms (default 1500), so the waits a running turn explains are known: message k can be typed no sooner than the end of the turn before it.
 *   codex  = real Codex 0.170.0 at a made-up /v1/responses server
 *   claude = real Claude Code (UT_CC_BIN) at a made-up /v1/messages server
 *   strict = Ferretry's own agent (ferretry-strict runtime, ACP) at the same made-up /v1/messages server
 * Run in a run folder by run-five.sh. Exit 1 when a message was lost, doubled, out of order or waited without a running turn to explain it.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, PROJ, USER_HOME, bunFor, call, envFor, fy, prepWorld, say, sleep, startDaemon, stopDaemon, TREES } from './lib.ts';

const tree = process.argv[2] ?? '';
const program = (process.argv[3] ?? '') as 'codex' | 'claude' | 'strict';
if (tree === '' || !existsSync(TREES[tree] as string) || !['codex', 'claude', 'strict'].includes(program)) throw new Error('usage: five.ts <treeKey> codex|claude|strict');
const DELAY = Number(process.env.UT_DELAY ?? '1500');
const codexBinary = process.env.CODEX_SIT_BINARY ?? join(process.env.HOME ?? '', '.cache/ferretry/codex/0.170.0/codex');
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const REPLY = 'SYNTHETIC-REPLY-FIVE';
/** UT_PRESET: make the login from a provider preset (deepseek, zai-glm, minimax, openrouter) with NO model chosen, as a person does. */
const PRESET = process.env.UT_PRESET ?? '';
const PRESET_SECRET: Record<string, string> = { kimi: 'MOONSHOT_API_KEY', deepseek: 'DEEPSEEK_API_KEY', 'zai-glm': 'ZAI_API_KEY', minimax: 'MINIMAX_API_KEY', openrouter: 'OPENROUTER_API_KEY' };
/** What each provider lists as its models (made up in the provider's own naming): the daemon picks from this list. */
const PROVIDER_MODELS: Record<string, string[]> = { kimi: ['kimi-k3', 'kimi-k3-turbo'], deepseek: ['deepseek-v4-flash', 'deepseek-v4-pro'], 'zai-glm': ['glm-5.4', 'glm-5.3-flash'], minimax: ['MiniMax-M3.1', 'MiniMax-M3.1-Flash-Preview'], openrouter: ['anthropic/claude-sonnet-5-5', 'deepseek/deepseek-v4-flash'] };
const modelsAsked: string[] = [];
const TOKENS = [1, 2, 3, 4, 5].map(k => `FIVE-${k}-ZQ`);

// ── made-up model servers; every request is recorded with its arrival and end time, and the messages it carries
interface Req { at: number; end?: number; body: string; marks: string[] }
const reqs: Req[] = [];
const record = (body: string): Req => {
  const r: Req = { at: Date.now(), body: body.length, marks: TOKENS.filter(t => body.includes(t)) } as unknown as Req;
  reqs.push(r);
  return r;
};
const isTurnBody = (text: string): boolean => !/"max_tokens":\s*1[,}]/u.test(text.slice(0, 600)) || program === 'codex';
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') {
      if (url.pathname.endsWith('/models')) { const ids = PROVIDER_MODELS[PRESET] ?? ['claude-haiku-4-5']; return Response.json({ data: ids.map(id => ({ id, type: 'model', display_name: id, created_at: '2025-10-01T00:00:00Z' })), has_more: false, first_id: ids[0], last_id: ids[ids.length - 1] }); }
      return Response.json({});
    }
    const text = await request.text();
    const body = (() => { try { return JSON.parse(text) as { stream?: boolean; model?: string }; } catch { return {}; } })() as { stream?: boolean; model?: string };
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const r = record(text);
    if (isTurnBody(text)) modelsAsked.push(String(body.model ?? '(none)'));
    const n = reqs.length;
    // only a model turn waits; Claude Code's small side requests (a title, a quota probe) answer at once
    const isTurn = program === 'codex' ? true : text.length > 1500 || r.marks.length > 0 || /turn-\d+\.md/u.test(text);
    if (isTurn) await sleep(DELAY);
    r.end = Date.now();
    if (program === 'codex') {
      const item = { type: 'message', id: `msg-${n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: REPLY, annotations: [] }] };
      const response = { id: `response-${n}`, object: 'response', created_at: 1, model: 'fake-model', status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } };
      const emit = (e: Record<string, unknown>): string => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`;
      return new Response(
        emit({ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }) + emit({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } }) + emit({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: REPLY }) + emit({ type: 'response.output_item.done', output_index: 0, item }) + emit({ type: 'response.completed', response }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }
    const message = { id: `msg_${n}`, type: 'message', role: 'assistant', model: body.model ?? 'fake-model', content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json(message);
    const ev: [string, unknown][] = [
      ['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }],
      ['message_stop', { type: 'message_stop' }],
    ];
    return new Response(ev.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  },
});
say(`made-up model server (${program === 'codex' ? '/v1/responses' : '/v1/messages'}) on 127.0.0.1:${server.port}; every answer takes ${DELAY} ms`);

prepWorld();
if (process.env.UT_SH !== 'dash') {
  const bash = Bun.which('bash');
  if (bash !== null && !existsSync(join(BIN, 'sh'))) symlinkSync(bash, join(BIN, 'sh'));
}
if (process.env.UT_CBIN !== undefined && !existsSync(join(BIN, 'fy'))) symlinkSync(join(process.env.UT_CBIN, 'fy'), join(BIN, 'fy'));
if (program === 'codex') {
  const codexHome = join(USER_HOME, '.codex');
  mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  writeFileSync(join(codexHome, 'config.toml'), `${process.env.UT_CODEX_MODEL === undefined ? "" : `model = "${process.env.UT_CODEX_MODEL}"\n`}model_provider = "fake"\ncheck_for_update_on_startup = false\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${server.port}/v1"\nwire_api = "responses"\n[analytics]\nenabled = false\n[features]\nplugins = false\napps = false\nresponses_websockets = false\nresponses_websockets_v2 = false\n[tui]\nscreen_reader_detection_done = true\n[projects.${JSON.stringify(PROJ)}]\ntrust_level = "trusted"\n`);
  writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-not-a-real-key' }), { mode: 0o600 });
  if (!existsSync(join(BIN, 'codex'))) symlinkSync(codexBinary, join(BIN, 'codex'));
}
if (program === 'claude') {
  rmSync(join(BIN, 'claude'), { force: true });
  symlinkSync(ccBin, join(BIN, 'claude'));
  chmodSync(join(BIN, 'claude'), 0o755);
}

// ── the panes' own text with the time (what the program typed, and when)
const paneFirst = new Map<string, number>();
let peeking = true;
const peek = (async (): Promise<void> => {
  while (peeking) {
    const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
    for (const sock of socks) {
      const panes = Bun.spawnSync(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index}'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
      for (const target of panes) {
        const shot = Bun.spawnSync(['tmux', '-S', sock, 'capture-pane', '-p', '-J', '-t', target], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString();
        for (const t of TOKENS) if (!paneFirst.has(t) && shot.includes(t)) paneFirst.set(t, Date.now());
      }
    }
    await sleep(100);
  }
})();

const up = await startDaemon('five', tree);
if (!up.ready) {
  say(`DAEMON DID NOT START: see ${up.log}`);
  process.exit(2);
}
let runtime = '';
if (program === 'codex') {
  fy(tree, ['runtime', 'link', 'codex', '--yes', '--name', 'five-host']);
  runtime = 'five-host';
} else {
  const keyName = PRESET === '' ? 'FIVE_KEY' : (PRESET_SECRET[PRESET] ?? 'FIVE_KEY');
  fy(tree, ['secret', 'set', keyName], `sk-made-up-${crypto.randomUUID()}`);
  fy(tree, ['runtime', 'link', 'claude-code', '--yes', '--name', 'five-claude-host']);
  const KEEPADDR = process.env.UT_KEEPADDR === '1';
  const env = PRESET === '' ? ['--env', 'ANTHROPIC_AUTH_TOKEN=${secret:FIVE_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`] : KEEPADDR ? [] : ['--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`];
  const who = PRESET === '' ? 'claude-code' : PRESET;
  if (program === 'claude') {
    const r = fy(tree, ['login', 'add', who, '--id', 'five-env', ...(PRESET === '' ? ['--no-sign-in'] : []), '--yes', ...env]);
    say(`login add five-env (${who}) -> ${r.code} ${r.code === 0 ? '' : r.out.slice(0, 300)}`);
    if (PRESET !== '') { const t = fy(tree, ['login', 'test', 'five-env']); say(`login test five-env -> ${t.code} ${(t.out + t.err).replace(/\s+/g, ' ').slice(0, 260)}`); const rf = await call('POST', '/v1/logins/five-env/model-list/refresh', {}); say(`model-list refresh -> ${rf.status} ${rf.text.slice(0, 200)}`); }
    runtime = 'five-env';
  } else {
    // Ferretry's own agent: an Anthropic-compatible key login with a weak model, then the same runtime.put the Sign-in page makes
    const r = fy(tree, ['login', 'add', who, '--id', 'five-key', ...(PRESET === '' ? ['--no-sign-in'] : []), '--yes', ...env, ...(PRESET === '' ? ['--env', 'ANTHROPIC_MODEL=claude-haiku-4-5'] : [])]);
    say(`login add five-key (${who}${KEEPADDR ? ', provider own address kept' : ', pointed at the made-up server'}) -> ${r.code} ${r.code === 0 ? '' : (r.out + ' ' + r.err).replace(/\s+/g, ' ').slice(0, 400)}`);
    const refreshed = await call('POST', '/v1/logins/five-key/model-list/refresh', {});
    say(`model-list refresh -> ${refreshed.status} ${refreshed.text.slice(0, 300)}`);
    const staged = await call('POST', '/v1/runtimes/proposals', { change: { kind: 'runtime.put', name: 'ferretry-strict', credential: 'five-key', profile: 'plain', createPlainProfile: true, harness: 'ferretry-strict', create: true } });
    say(`runtime.put staged -> ${staged.status} ${staged.text.slice(0, 160)}`);
    const applied = await call('POST', `/v1/runtimes/proposals/${String(staged.json?.id ?? '')}/apply`, {});
    say(`runtime.put applied -> ${applied.status} ${applied.text.slice(0, 160)}`);
    const list = await call('GET', '/v1/runtimes');
    runtime = ((list.json?.runtimes ?? []) as { name: string; wrapper: string }[]).find(x => x.name === 'ferretry-strict')?.wrapper ?? 'ferretry-strict';
  }
}
await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
say(`runtime for the proof: ${runtime}`);

const harness = program === 'codex' ? 'codex' : program === 'claude' ? 'claude-code' : 'ferretry-strict';
const started = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: `Five${program}`, prompt: 'hi' });
say(`start: HTTP ${started.status} ${started.status >= 300 ? started.text.slice(0, 200) : ''}`);
if (process.env.UT_STARTONLY === '1') {
  console.log(`\nSTART ONLY (${program}, ${PRESET || 'custom gateway'}${process.env.UT_KEEPADDR === '1' ? ', provider address kept' : ''}): HTTP ${started.status} ${started.status >= 300 ? started.text.slice(0, 200) : 'started'}`);
  peeking = false; await peek; await stopDaemon('SIGTERM'); server.stop(true); process.exit(started.status < 300 ? 0 : 1);
}
const id = String(started.json?.id ?? '');
if (id === '') {
  console.log(`\nFIVE MESSAGES (${program}) NOT RUN: the first turn did not start: HTTP ${started.status} ${started.text.slice(0, 300)}`);
  peeking = false;
  await peek;
  await stopDaemon('SIGTERM');
  server.stop(true);
  process.exit(1);
}
const transcript = (): string => fy(tree, ['transcript', id, '--json', '--limit', '200']).out;
let first = false;
for (let i = 0; i < 90 && !first; i++) {
  first = transcript().includes(REPLY);
  if (!first) await sleep(500);
}
say(`first turn answered: ${first}`);
await sleep(1500);

// five messages, one after the other, none waits for the one before
const argv = (text: string): string[] => (process.env.UT_CBIN === undefined ? [bunFor(tree), join(TREES[tree] as string, 'packages/cli/bin/fy.ts'), 'send', id, text] : [join(process.env.UT_CBIN, 'fy'), 'send', id, text]);
const sentAt: number[] = [];
const procs: Promise<number>[] = [];
const mark = reqs.length;
for (let k = 0; k < 5; k++) {
  sentAt.push(Date.now());
  const child = Bun.spawn(argv(`${TOKENS[k]} please just acknowledge`), { cwd: PROJ, env: envFor(), stdout: 'ignore', stderr: 'ignore' });
  procs.push(child.exited);
  await sleep(40);
}
const t0 = sentAt[0] ?? Date.now();
const deadline = Date.now() + 150_000;
while (Date.now() < deadline) {
  if (TOKENS.every(t => reqs.slice(mark).some(r => r.marks.includes(t)))) break;
  await sleep(250);
}
await Promise.all(procs);
await sleep(DELAY + 2500);
peeking = false;
await peek;
const finalText = transcript();
const count = (t: string): number => finalText.split(t).length - 1;
const rows: string[] = [];
let bad = 0;
let prevTyped = 0;
let prevEnd = 0;
for (let k = 0; k < 5; k++) {
  const tok = TOKENS[k] as string;
  const firstReq = reqs.slice(mark).find(r => r.marks.includes(tok));
  const typed = firstReq?.at;
  const pane = paneFirst.get(tok);
  const n = count(tok);
  const latency = typed === undefined ? 'NEVER' : `${typed - (sentAt[k] as number)} ms`;
  // a wait is explained when it is no longer than the end of the turn that was running when it was sent (plus a 2 s allowance for the program)
  const earlier = reqs.slice(mark).filter(r => r.at < (typed ?? Infinity) && !r.marks.includes(tok));
  const lastEnd = earlier.reduce((m, r) => Math.max(m, r.end ?? r.at), 0);
  const explained = typed === undefined ? false : typed - Math.max(sentAt[k] as number, lastEnd) <= 2500;
  const inOrder = typed !== undefined && typed >= prevTyped;
  const once = n === 1;
  if (typed === undefined || !once || !inOrder || !explained) bad += 1;
  rows.push(`${k + 1} | ${tok} | sent->model sees it ${latency} | pane showed it ${pane === undefined ? '-' : `${pane - (sentAt[k] as number)} ms`} | typed ${typed === undefined ? '-' : `+${typed - t0} ms from the first send`} | in transcript ${n}x | ${once ? 'once' : 'NOT once'} | ${inOrder ? 'in order' : 'OUT OF ORDER'} | ${explained ? 'wait explained by a running turn' : 'UNEXPLAINED WAIT'}`);
  prevTyped = typed ?? prevTyped;
  prevEnd = firstReq?.end ?? prevEnd;
}
console.log(`\nFIVE MESSAGES IN A ROW (${program}, tree ${tree}, ${process.env.UT_CBIN === undefined ? 'source' : 'compiled'} programs, sh ${process.env.UT_SH === 'dash' ? 'dash' : 'bash'}; every model answer takes ${DELAY} ms): ${bad} of 5 wrong`);
console.log('n | message | sent -> model sees it | pane | typed at | transcript | once? | order | wait');
for (const row of rows) console.log(row);
{
  const tally = new Map<string, number>();
  for (const m of modelsAsked) tally.set(m, (tally.get(m) ?? 0) + 1);
  console.log(`MODELS ASKED (model of every turn request, never a key; ${program}${PRESET === '' ? '' : ` on preset ${PRESET}`}, no model chosen by the person): ${[...tally].map(([m, n]) => `${m} x${n}`).join(', ')}`);
}
console.log(`model turns during the five: ${reqs.slice(mark).filter(r => r.marks.length > 0).length} requests carried a message; ${reqs.length - mark} requests in all`);
const logFile = join(HOME, 'logs', 'fyd.log');
const warn = (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '').split('\n').filter(l => /"level":"(warn|error)"/u.test(l) && /queue|send|deliver|typed|pane|message/iu.test(l)).slice(-6);
console.log(`DAEMON LOG (send/queue/pane warnings, last ${warn.length}):`);
for (const l of warn) console.log(l.slice(0, 400));
await stopDaemon('SIGTERM');
server.stop(true);
process.exit(bad === 0 ? 0 : 1);
