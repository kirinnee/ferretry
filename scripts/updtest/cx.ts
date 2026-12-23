/**
 * cx.ts <tree> — S17: the REAL Codex program (pinned 0.170.0, no login) against a made-up model server, started through the daemon of <tree>
 * (`bun fyd.ts`), by `fy new` and POST /v1/ferrets, in each permission mode (config/harness-codex.yaml permissionMode skip|auto) and each session
 * mode, first prompt "hi". SEEN = the first turn was typed, the model server saw "hi", and its reply stands in the transcript.
 * Run inside a run folder: UT_ROOT=<folder> (see run-codex-proof.sh). Prints a table; exit 1 when any row is not SEEN.
 */
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, LOGS, PROJ, USER_HOME, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon, TREES } from './lib.ts';

const tree = process.argv[2] ?? '';
if (tree === '' || !existsSync(TREES[tree] as string)) throw new Error(`usage: cx.ts <treeKey>; no worktree for '${tree}'`);
const codexBinary = process.env.CODEX_SIT_BINARY ?? join(process.env.HOME ?? '', '.cache/ferretry/codex/0.170.0/codex');
if (!existsSync(codexBinary)) throw new Error(`the pinned Codex is missing: ${codexBinary}`);

// ── the made-up model server (the shape protocol-turns.test.ts serves): every request gets one streamed reply
const REPLY = 'SYNTHETIC-REPLY-HI';
const prompts: string[] = [];
const promptTimes: number[] = [];
const model = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'POST') return new Response('{}', { headers: { 'content-type': 'application/json' } });
    const body = (await request.json().catch(() => ({}))) as { input?: unknown[] };
    prompts.push(JSON.stringify(body.input ?? []));
    promptTimes.push(Date.now());
    const n = prompts.length;
    const item = { type: 'message', id: `msg-${n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: REPLY, annotations: [] }] };
    const response = { id: `response-${n}`, object: 'response', created_at: 1, model: 'fake-model', status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } };
    say(`model server: POST ${url.pathname} (#${n})`);
    return new Response(
      new ReadableStream({
        start(controller) {
          const emit = (event: Record<string, unknown>): void => controller.enqueue(new TextEncoder().encode(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`));
          emit({ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } });
          emit({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } });
          emit({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: REPLY });
          emit({ type: 'response.output_item.done', output_index: 0, item });
          emit({ type: 'response.completed', response });
          controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  },
});
say(`model server on 127.0.0.1:${model.port}; pinned Codex ${codexBinary}`);

prepWorld();
const codexHome = join(USER_HOME, '.codex');
mkdirSync(codexHome, { recursive: true, mode: 0o700 });
writeFileSync(
  join(codexHome, 'config.toml'),
  `model = "fake-model"
model_provider = "fake"
check_for_update_on_startup = false
[model_providers.fake]
name = "fake"
base_url = "http://127.0.0.1:${model.port}/v1"
wire_api = "responses"
[analytics]
enabled = false
[features]
plugins = false
apps = false
responses_websockets = false
responses_websockets_v2 = false
[tui]
screen_reader_detection_done = true
[projects.${JSON.stringify(PROJ)}]
trust_level = "trusted"
`,
);
// A host sign-in the import can see: a made-up key, never a real login.
writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-not-a-real-key' }), { mode: 0o600 });
if (process.env.UT_SHIM === '1') {
  // A thin look-through: logs what the program was started with (is stdin a terminal, TERM, argv) and then execs the REAL pinned Codex.
  writeFileSync(
    join(BIN, 'codex'),
    `#!/bin/sh\n{ echo "--- $(date +%T) argv: $0 $*"; if [ -t 0 ]; then echo stdin-is-a-tty; else echo stdin-is-NOT-a-tty; fi; ls -l /proc/$/fd/0 /proc/$/fd/1 /proc/$/fd/2; echo "TERM=$TERM CODEX_HOME=$CODEX_HOME HOME=$HOME"; } >> ${process.env.UT_ROOT}/shim.log 2>&1\nexec ${codexBinary} "$@"\n`,
    { mode: 0o755 },
  );
} else if (!existsSync(join(BIN, 'codex'))) symlinkSync(codexBinary, join(BIN, 'codex'));
chmodSync(join(BIN, 'codex'), 0o755);
// The pane script starts the Codex screen with `<&0 &`. bash keeps the pane's terminal for that; dash (/bin/sh on Debian and Ubuntu, so on these servers)
// hands it /dev/null and Codex stops with "stdin is not a terminal". The owner's machine runs a bash `sh`, so the rig puts one first on PATH
// (UT_SH=dash keeps the server's own sh, which shows the dash fault).
if (process.env.UT_SH !== 'dash') {
  const bash = Bun.which('bash');
  if (bash === null) throw new Error('bash is needed');
  if (!existsSync(join(BIN, 'sh'))) symlinkSync(bash, join(BIN, 'sh'));
}

// Live replies is the `streaming` plugin (on unless plugins.yaml says off): UT_STREAMING=off switches it off before the first boot
say(`rig: sh=${process.env.UT_SH === 'dash' ? 'the server own sh (dash)' : 'bash'}, Live replies ${process.env.UT_STREAMING === 'off' ? 'OFF' : 'ON (default)'}, port ${process.env.UT_PORT ?? '7491'}`);
const rows: { how: string; perm: string; id: string; started: string; typed: string; reply: string; state: string; verdict: string; note: string }[] = [];
let code = 0;
const up = await startDaemon('cx', tree);
if (!up.ready) {
  say(`DAEMON DID NOT START: see ${up.log}`);
  model.stop(true);
  process.exit(2);
}
let daemon = up;
if (process.env.UT_STREAMING === 'off') {
  // Live replies is the `streaming` plugin: off through the product's own verb, then one restart so the switch is applied
  let off = fy(tree, ['plugin', 'off', 'streaming']);
  if (off.code !== 0) off = fy(tree, ['plugin', 'off', 'streaming', '--yes']);
  say(`fy plugin off streaming -> ${off.code}: ${(off.out + off.err).replace(/\s+/gu, ' ').slice(0, 200)}`);
  await stopDaemon('SIGTERM');
  daemon = await startDaemon('cx2', tree);
  if (!daemon.ready) {
    say(`DAEMON DID NOT RESTART: see ${daemon.log}`);
    model.stop(true);
    process.exit(2);
  }
  const pl = fy(tree, ['plugin', 'ls']);
  say(`plugin streaming now: ${(pl.out.split('\n').find(l => /streaming|Live replies/iu.test(l)) ?? '(not listed)').trim()}`);
}
const scan = fy(tree, ['runtime', 'scan', '--json']);
say(`runtime scan: ${scan.out.slice(0, 300)}`);
const link = fy(tree, ['runtime', 'link', 'codex', '--yes', '--name', 'cx-host']);
say(`runtime link codex -> ${link.code}: ${(link.out + link.err).trim().slice(0, 300)}`);
const rts = fy(tree, ['runtime', 'ls']);
say(`runtimes:\n${rts.out.trim().slice(0, 800)}`);
const runtime = /\bcx-host\b/u.test(rts.out) ? 'cx-host' : (/(codex[-\w]*)/u.exec(rts.out)?.[1] ?? 'cx-host');

const setPermission = async (perm: 'skip' | 'auto'): Promise<void> => {
  const cur = await call('GET', '/v1/config/file?path=harness-codex.yaml');
  const put = await call('PUT', '/v1/config/file', { path: 'harness-codex.yaml', text: `permissionMode: ${perm}\n`, etag: cur.json?.etag ?? '' });
  say(`permissionMode ${perm}: HTTP ${put.status}`);
  if (put.status >= 300) say(put.text.slice(0, 300));
  await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
};

const transcriptText = (id: string): string => {
  const t = fy(tree, ['transcript', id, '--json', '--limit', '50']);
  return t.out;
};

const attempt = async (how: string, perm: string, start: () => Promise<{ id: string; status: string; note: string }>): Promise<void> => {
  const before = prompts.length;
  const s = await start();
  let state = '-';
  let typed = false;
  let reply = false;
  if (s.id !== '') {
    for (let i = 0; i < 90; i++) {
      await sleep(1000);
      const f = await call('GET', `/v1/ferrets/${s.id}`);
      state = String(f.json?.state ?? '-');
      typed = prompts.length > before;
      reply = transcriptText(s.id).includes(REPLY);
      if (reply) break;
      if (state === 'failed' || state === 'ended' || state === 'stopped') break;
    }
  }
  const verdict = reply ? 'SEEN' : 'NOT SEEN';
  if (!reply) code = 1;
  rows.push({ how, perm, id: s.id.slice(-6), started: s.status, typed: typed ? 'yes' : 'no', reply: reply ? 'yes' : 'no', state, verdict, note: s.note.slice(0, 200) });
  say(`${verdict}  ${how} perm=${perm}: start ${s.status}, model server asked: ${typed}, reply in chat: ${reply}, state ${state} ${s.note.slice(0, 160)}`);
};

// A look at every pane while a start runs: what the real Codex printed, so a failure says where it stopped (peek.log)
const peekFile = join(process.env.UT_ROOT ?? '.', 'peek.log');
let peeking = true;
const seen = new Set<string>();
/** Per pane: when it was first seen, when its Codex first drew a prompt, when it died or took the typed text (the clock of this process, ms) */
const paneTimes = new Map<string, { first: number; ready?: number; typed?: number; dead?: number }>();
const peek = (async (): Promise<void> => {
  while (peeking) {
    const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
    for (const sock of socks) {
      const panes = Bun.spawnSync(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index} #{pane_pid} #{pane_current_command} :: #{pane_start_command}'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
      for (const p of panes) {
        const target = p.split(' ')[0] ?? '';
        const shot = Bun.spawnSync(['tmux', '-S', sock, 'capture-pane', '-p', '-t', target], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().replace(/\n+$/u, '');
        const now = Date.now();
        const pt = paneTimes.get(target) ?? { first: now };
        paneTimes.set(target, pt);
        if (pt.ready === undefined && /Ask Codex to do anything|Working \(/u.test(shot)) pt.ready = now;
        if (pt.typed === undefined && /Read the file .*turn-\d+\.md/su.test(shot)) pt.typed = now;
        if (pt.dead === undefined && /Pane is dead/u.test(shot)) pt.dead = now;
        const key = target + shot;
        if (!seen.has(key)) {
          seen.add(key);
          writeFileSync(peekFile, `\n--- ${new Date().toISOString()} ${sock.split('/').slice(-3).join('/')} ${p}\n${shot}\n`, { flag: 'a' });
        }
      }
    }
    await sleep(150);
  }
})();
const loopN = Number(process.env.UT_LOOP ?? '0');
if (loopN > 0) {
  // First-turn starts alone, one after the other: how many miss, and how long each pane took to its prompt
  const fresh = process.env.UT_FRESH === '1';
  const starts: { n: number; reqAt: number; ms: number; status: string; ok: boolean }[] = [];
  for (let k = 1; k <= loopN; k++) {
    if (fresh && k > 1) {
      await stopDaemon('SIGTERM');
      const again = await startDaemon(`cx-fresh${k}`, tree);
      if (!again.ready) {
        say('DAEMON DID NOT RESTART');
        process.exit(2);
      }
      await sleep(1500);
    }
    const t0 = Date.now();
    const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'codex', mode: 'auto', runtime, name: `CxLoop${k}`, prompt: 'hi' });
    const ms = Date.now() - t0;
    const id = String(r.json?.id ?? '');
    let ok = false;
    if (r.status < 300 && id !== '') {
      for (let i = 0; i < 40 && !ok; i++) {
        ok = transcriptText(id).includes(REPLY);
        if (!ok) await sleep(500);
      }
      await call('POST', `/v1/ferrets/${id}/stop`, {});
    }
    starts.push({ n: k, reqAt: t0, ms, status: r.status < 300 ? `HTTP ${r.status}` : `HTTP ${r.status} ${r.text.slice(0, 90)}`, ok });
    say(`loop ${k}/${loopN}: ${ok ? 'SEEN' : 'MISS'} start answered in ${ms} ms (${r.status})`);
    if (!fresh) await sleep(300);
  }
  peeking = false;
  await peek;
  const panes = [...paneTimes.entries()].map(([name, t]) => ({ name, ...t })).sort((a, b) => a.first - b.first);
  console.log(`\nFIRST-TURN LOOP (${fresh ? 'a fresh daemon for every start' : 'one daemon, starts one after the other'}): ${loopN} starts, ${starts.filter(x => !x.ok).length} MISSED`);
  console.log('start | result | request->answer ms | pane first seen -> prompt drawn ms | prompt drawn -> text in composer ms | pane ->  dead ms');
  const pick = (i: number): string => {
    const p = panes[i];
    const st = starts[i];
    if (p === undefined || st === undefined) return '- | - | -';
    return `${p.ready === undefined ? 'never' : p.ready - p.first} | ${p.ready !== undefined && p.typed !== undefined ? p.typed - p.ready : '-'} | ${p.dead === undefined ? '-' : p.dead - p.first}`;
  };
  starts.forEach((st, i) => console.log(`${st.n} | ${st.ok ? 'SEEN' : 'MISS ' + st.status} | ${st.ms} | ${pick(i)}`));
  const slow = panes.map(p => (p.ready === undefined ? Number.POSITIVE_INFINITY : p.ready - p.first)).sort((a, b) => b - a).slice(0, 5);
  console.log(`SLOWEST FIVE panes to prompt (ms): ${slow.join(', ')}  | the code waits up to 30 attempts of 100,200,400,800 then 1000 ms = 27500 ms of sleeping (pane-delivery.ts waitReady)`);
  const logFile = join(HOME, 'logs', 'fyd.log');
  const hits = (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '').split('\n').filter(l => /did not get into its pane/iu.test(l));
  console.log(`DAEMON LOG: ${hits.length} 'did not get into its pane' line(s)`);
  for (const l of hits.slice(0, 6)) console.log(l.slice(0, 500));

  {
    // the line "typed and sent once ... nothing shows that it began": how often, and did the model server get a request in that start
    const lf = join(HOME, 'logs', 'fyd.log');
    const lines = (existsSync(lf) ? readFileSync(lf, 'utf8') : '').split('\n').filter(l => /typed and sent once|nothing shows that it began/iu.test(l));
    console.log(`\nLINE "typed and sent once ... nothing shows that it began; it was not sent again": ${lines.length} time(s) in ${starts.length} starts (${lf})`);
    for (const l of lines.slice(0, 10)) {
      const at = Date.parse(/"at":"([^"]+)"/u.exec(l)?.[1] ?? '');
      const win = starts.find(st => at >= st.reqAt - 200 && at <= st.reqAt + st.ms + 1500);
      const asked = win === undefined ? -1 : promptTimes.filter(t => t >= win.reqAt && t <= win.reqAt + win.ms + 8000).length;
      console.log(`  start ${win?.n ?? '?'}: start answered ${win?.status ?? '?'}, ${win?.ok ? 'reply in the transcript' : 'NO reply in the transcript'}, model-server requests during that start: ${asked < 0 ? '?' : asked}  | ${l.slice(0, 380)}`);
    }
  }
  await stopDaemon('SIGTERM');
  model.stop(true);
  process.exit(starts.some(x => !x.ok) ? 1 : 0);
}
let n = 0;
for (const perm of ['skip', 'auto'] as const) {
  await setPermission(perm);
  const folder = PROJ;
  await attempt('POST /v1/ferrets mode=auto prompt=hi', perm, async () => {
    const r = await call('POST', '/v1/ferrets', { folder, harness: 'codex', mode: 'auto', runtime, name: `CxPost${perm}A${n++}`, prompt: 'hi' });
    return { id: String(r.json?.id ?? ''), status: `HTTP ${r.status}`, note: r.status >= 300 ? r.text : '' };
  });
  await attempt('POST /v1/ferrets mode=interactive prompt=hi', perm, async () => {
    const r = await call('POST', '/v1/ferrets', { folder, harness: 'codex', mode: 'interactive', runtime, name: `CxPost${perm}I${n++}`, prompt: 'hi' });
    return { id: String(r.json?.id ?? ''), status: `HTTP ${r.status}`, note: r.status >= 300 ? r.text : '' };
  });
  await attempt('fy new --mode auto "hi"', perm, async () => {
    const r = fy(tree, ['new', '--runtime', runtime, '--mode', 'auto', '--name', `CxNew ${perm} ${n++}`, '--allow-scratch', '--json', 'hi']);
    const id = /"id"\s*:\s*"([^"]+)"/u.exec(r.out)?.[1] ?? /\b(m[0-9a-z]{7}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1] ?? '';
    return { id, status: `exit ${r.code}`, note: (r.out + r.err).replace(/\s+/gu, ' ').slice(0, 200) };
  });
}

// resume and Restart of a ferret that started: each must take a new turn the model server sees and answer in the chat
const countReplies = (id: string): number => transcriptText(id).split(REPLY).length - 1;
const sample = rows.find(r => r.verdict === 'SEEN');
if (sample !== undefined) {
  const list = await call('GET', '/v1/ferrets');
  const full = ((list.json ?? []) as { id: string }[]).map(x => x.id).find(i => i.endsWith(sample.id)) ?? '';
  const step = async (what: string, act: () => Promise<string>): Promise<void> => {
    const note = await act();
    // A revive never types a turn of its own: the proof is that the ferret is alive again and a message sent to it now is typed, run and answered.
    for (let i = 0; i < 30; i++) {
      const st = String((await call('GET', `/v1/ferrets/${full}`)).json?.state ?? '-');
      if (st === 'idle') break;
      await sleep(1000);
    }
    const asked = prompts.length;
    const replies = countReplies(full);
    const sent = fy(tree, ['send', full, 'hi again']);
    let ok = false;
    for (let i = 0; i < 60 && !ok; i++) {
      await sleep(1000);
      ok = prompts.length > asked && countReplies(full) > replies;
    }
    const f2 = await call('GET', `/v1/ferrets/${full}`);
    rows.push({ how: what, perm: 'auto', id: full.slice(-6), started: note.slice(0, 40), typed: prompts.length > asked ? 'yes' : 'no', reply: ok ? 'yes' : 'no', state: String(f2.json?.state ?? '-'), verdict: ok ? 'SEEN' : 'NOT SEEN', note: ok ? '' : `${note} ${(sent.out + sent.err).replace(/\s+/gu, ' ')}`.slice(0, 220) });
    if (!ok) code = 1;
    say(`${ok ? 'SEEN' : 'NOT SEEN'}  ${what}: ${note.slice(0, 160)}`);
  };
  if (full !== '') {
    await step('stop, resume, then a new message', async () => {
      const a = await call('POST', `/v1/ferrets/${full}/stop`, {});
      await sleep(1500);
      const b = await call('POST', `/v1/ferrets/${full}/resume`, {});
      return `stop HTTP ${a.status}, resume HTTP ${b.status} ${b.status >= 300 ? b.text : ''}; then fy send 'hi again'`;
    });
    await step('Restart, then a new message', async () => {
      const r = await call('POST', '/v1/restarts', { scope: 'ids', ids: [full], when: 'now' });
      return `HTTP ${r.status} ${r.text.slice(0, 160)}`;
    });
  }
}

console.log('\nCODEX PROOF (real Codex 0.170.0, made-up model server, no login) on tree ' + tree);
console.log('start path | permissionMode | ferret | start | model server was asked | reply in chat | state | verdict | note');
for (const r of rows) console.log(`${r.how} | ${r.perm} | ${r.id} | ${r.started} | ${r.typed} | ${r.reply} | ${r.state} | ${r.verdict} | ${r.note}`);
if (existsSync(peekFile)) console.log(`\nPANE VIEW (first 60 lines of ${peekFile}):\n${readFileSync(peekFile, 'utf8').split('\n').slice(0, 60).join('\n')}`);
console.log(`\nVERDICT: ${code === 0 ? 'all SEEN' : 'FAULT REPRODUCED: ' + rows.filter(r => r.verdict !== 'SEEN').length + ' of ' + rows.length + ' not seen'}; daemon log ${LOGS} and ${HOME}/logs/fyd.log`);
peeking = false;
await peek;
{
  // the daemon's own explanation of a first turn that did not get in (its log line, in full)
  const logFile = join(HOME, 'logs', 'fyd.log');
  const hits = (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '').split('\n').filter(l => /did not get into its pane|could not be typed/iu.test(l));
  console.log(`\nDAEMON LOG: ${hits.length} line(s) about a first turn that did not get into its pane (${logFile})`);
  for (const l of hits.slice(0, 8)) console.log(l.slice(0, 1200));
}
const down = await stopDaemon('SIGTERM');
say(`stopped: ${JSON.stringify(down)}`);
model.stop(true);
process.exit(code);
