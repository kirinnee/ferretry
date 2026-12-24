/**
 * rp.ts — DO A FERRET'S OWN REPORTS REALLY ARRIVE? (dominik's order of 2026-12-23 11:03 AM PT; task F13783). The real pinned Codex (0.170.0) and the real Claude Code at made-up model servers,
 * through the daemon of the build in UT_CBIN (compiled). A report is a hook that POSTs /v1/ferrets/hook-event with the ferret's own credential; the daemon stores nothing of it, so ARRIVAL is
 * COUNTED through the daemon's own per-ferret limiter (30 reports a minute, then 429): after a scenario the rig sends probes with the ferret's credential until the first 429; arrived = 30 - accepted.
 * Rows (UT_ROWS, comma list): r1 (Codex reports + 'Hooks need review'), r9 (daemon away: seconds per turn). Prints plain lines; never a credential value.
 */
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { proxyStats, startProxy, tokHash, type Seen } from './rp-proxy.ts';
import { BIN, HOME, PROJ, USER_HOME, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const TREE = process.env.UT_TREE_KEY ?? 'f5-base';
const ROWS = (process.env.UT_ROWS ?? 'r1').split(',');
const codexBinary = process.env.CODEX_SIT_BINARY ?? join(process.env.HOME ?? '', '.cache/ferretry/codex/0.170.0/codex');
const out = (line = ''): void => console.log(line);
const toolNames = new Set<string>();
const QUESTION = /Hooks? need|need review|Do you trust|trust this|Would you like|\(y\/n\)|Press enter to continue|approve|Update available/i;

// ---- the made-up Codex model server (Responses API)
const sseEvent = (e: Record<string, unknown>): Uint8Array => new TextEncoder().encode(`event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`);
let nModel = 0;
const modelLog: { at: number; kind: string }[] = [];
const userLog: { at: number; text: string }[] = [];
const model = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'POST') return new Response('{}', { headers: { 'content-type': 'application/json' } });
    const body = (await request.json().catch(() => ({}))) as { input?: { role?: string; type?: string; content?: { text?: string }[] | string }[]; tools?: { name?: string; type?: string }[] };
    for (const t of body.tools ?? []) if (t.name) toolNames.add(t.name);
    const inputs = body.input ?? [];
    const flat = JSON.stringify(inputs);
    const n = ++nModel;
    const userTexts = inputs.filter(i => i.role === 'user').map(i => (typeof i.content === 'string' ? i.content : (i.content ?? []).map(c => c.text ?? '').join(' ')));
    let lastUser = userTexts[userTexts.length - 1] ?? '';
    const fileM = /(\/\S*turns\/turn-\d+\.md)/.exec(lastUser);
    if (fileM !== null) { try { lastUser += ' ' + readFileSync(fileM[1] as string, 'utf8'); } catch { /* none */ } }
    const toolDone = inputs.some(i => i.type === 'function_call_output');
    const wantsProbe = /FYPROBE/.test(lastUser) && !toolDone;
    const wantsPerm = /PERM/.test(lastUser) && !toolDone;
    const askM = /ASKFY (\w+) (choice|reply)/.exec(lastUser);
    const wantsAsk = askM !== null && !toolDone;
    const runM = /RUNSH (\w+) :: ([A-Za-z0-9+/=]+)/.exec(lastUser);
    const wantsRun = runM !== null && !toolDone;
    if (!toolDone) userLog.push({ at: Date.now(), text: lastUser.slice(-400) });
    const slow = /SLOW(\d+)/.exec(lastUser);
    modelLog.push({ at: Date.now(), kind: wantsPerm ? 'perm' : slow ? 'slow' : /summar|compact|handoff/i.test(lastUser) ? 'compact' : 'plain' });
    if (slow) await sleep(Number(slow[1]) * 1000);
    const text = /summar|compact|handoff/i.test(lastUser) ? 'SYNTHETIC-SUMMARY' : 'SYNTHETIC-REPLY';
    void flat; void url;
    let item: Record<string, unknown>;
    if (wantsProbe) {
      const name = [...toolNames].find(x => /^shell$|shell_command|exec_command/.test(x)) ?? 'exec_command';
      const cmd = `(echo "FY_HOME=\${FY_HOME:-unset} FY_PORT=\${FY_PORT:-unset} FY_URL=\${FY_URL:-unset}"; fy ps 2>&1 | cut -c1-80 | head -12) > ${process.env.UT_ROOT}/fyprobe-six.txt 2>&1`;
      item = { type: 'function_call', id: `fc-${n}`, call_id: `call-${n}`, name, arguments: JSON.stringify(name === 'exec_command' ? { cmd } : { command: ['bash', '-lc', cmd] }), status: 'completed' };
    } else if (wantsRun) {
      const name = [...toolNames].find(x => /^shell$|shell_command|exec_command/.test(x)) ?? 'exec_command';
      const base = `${process.env.UT_ROOT}/runsh-${runM?.[1]}`;
      const cmd = `(echo '${runM?.[2]}' | base64 -d > ${base}.sh; PATH=:\$PATH timeout 25 bash ${base}.sh > ${base}.txt 2>&1; echo "EXIT $?" >> ${base}.txt)`;
      item = { type: 'function_call', id: `fc-${n}`, call_id: `call-${n}`, name, arguments: JSON.stringify(name === 'exec_command' ? { cmd } : { command: ['bash', '-lc', cmd] }), status: 'completed' };
    } else if (wantsAsk) {
      const name = [...toolNames].find(x => /^shell$|shell_command|exec_command/.test(x)) ?? 'exec_command';
      const opts = askM?.[2] === 'choice' ? '--kind choice --option Alpha --option Beta' : '--kind reply';
      const cmd = `fy agenda add "ASKQ-${askM?.[1]} which one do you want" --title "Which one" --premise "the walk needs one answer" --context "made-up test question" ${opts} > ${process.env.UT_ROOT}/a1-raise-${askM?.[1]}.txt 2>&1`;
      item = { type: 'function_call', id: `fc-${n}`, call_id: `call-${n}`, name, arguments: JSON.stringify(name === 'exec_command' ? { cmd } : { command: ['bash', '-lc', cmd] }), status: 'completed' };
    } else if (wantsPerm) {
      const kindM = /PERM([STL]) /.exec(lastUser)?.[1];
      const why = /NOWHY/.test(lastUser) ? undefined : 'List the made-up demo folder so the next step can name its files';
      const cmdText = kindM === 'S' ? 'echo made-up-text >> notes.txt' : kindM === 'T' ? 'echo first-made-up-line >> notes.txt\necho second-made-up-line >> notes.txt\necho third >> notes.txt' : kindM === 'L' ? 'echo aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa >> notes.txt' : undefined;
      const marker = `${process.env.UT_ROOT}/marker-${/PERM (\w+)/.exec(lastUser)?.[1] ?? 'x'}`;
      if (cmdText !== undefined) {
        const nm = [...toolNames].find(x => /^shell$|shell_command|exec_command/.test(x)) ?? 'shell';
        const a2 = nm === 'shell' ? { command: ['bash', '-lc', cmdText], with_escalated_permissions: true, ...(why === undefined ? {} : { justification: why }) }
          : nm === 'exec_command' ? { cmd: cmdText, sandbox_permissions: 'require_escalated', ...(why === undefined ? {} : { justification: why }) }
            : { command: cmdText, with_escalated_permissions: true, ...(why === undefined ? {} : { justification: why }) };
        item = { type: 'function_call', id: `fc-${n}`, call_id: `call-${n}`, name: nm, arguments: JSON.stringify(a2), status: 'completed' };
      } else {
      const name = [...toolNames].find(t => /^shell$|shell_command|exec_command/.test(t)) ?? 'shell';
      const args = name === 'shell' ? { command: ['bash', '-lc', `touch ${marker}`], with_escalated_permissions: true, justification: 'rig: asks the person' }
        : name === 'exec_command' ? { cmd: `touch ${marker}`, sandbox_permissions: 'require_escalated', justification: 'rig: asks the person' }
          : { command: `touch ${marker}`, with_escalated_permissions: true, justification: 'rig: asks the person' };
      item = { type: 'function_call', id: `fc-${n}`, call_id: `call-${n}`, name, arguments: JSON.stringify(args), status: 'completed' };
      }
    } else item = { type: 'message', id: `msg-${n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
    const response = { id: `response-${n}`, object: 'response', created_at: 1, model: 'fake-model', status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } };
    return new Response(new ReadableStream({
      start(c) {
        c.enqueue(sseEvent({ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }));
        c.enqueue(sseEvent({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', ...(item.type === 'message' ? { content: [] } : {}) } }));
        if (item.type === 'message') c.enqueue(sseEvent({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: text }));
        c.enqueue(sseEvent({ type: 'response.output_item.done', output_index: 0, item }));
        c.enqueue(sseEvent({ type: 'response.completed', response }));
        c.close();
      },
    }), { headers: { 'content-type': 'text/event-stream' } });
  },
});
say(`model server on 127.0.0.1:${model.port}`);

prepWorld();
const codexHome = join(USER_HOME, '.codex');
mkdirSync(codexHome, { recursive: true, mode: 0o700 });
writeFileSync(join(codexHome, 'config.toml'), `model = "fake-model"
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
`);
writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-not-a-real-key' }), { mode: 0o600 });
if (!existsSync(join(BIN, 'codex'))) symlinkSync(codexBinary, join(BIN, 'codex'));
const bash = Bun.which('bash');
if (bash !== null && !existsSync(join(BIN, 'sh'))) symlinkSync(bash, join(BIN, 'sh'));

const cbin = process.env.UT_CBIN as string;
out(`##### RP build ${cbin.split('/').pop()} rows ${ROWS.join(',')}`);
const up = await startDaemon('rp', TREE);
if (!up.ready) { out('DAEMON DID NOT START'); process.exit(2); }
const link = fy(TREE, ['runtime', 'link', 'codex', '--yes', '--name', 'cx-host']);
out(`runtime link codex -> ${link.code}`);
const rts = fy(TREE, ['runtime', 'ls']);
const runtime = /\bcx-host\b/u.test(rts.out) ? 'cx-host' : (/(codex[-\w]*)/u.exec(rts.out)?.[1] ?? 'cx-host');

// ---- helpers: panes, the harness process, the report count
const panes = (): { sock: string; target: string; cmd: string }[] => {
  const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
  const res: { sock: string; target: string; cmd: string }[] = [];
  for (const sock of socks) for (const p of Bun.spawnSync(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index} #{pane_current_command}'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '')) res.push({ sock, target: p.split(' ')[0] ?? '', cmd: p.split(' ').slice(1).join(' ') });
  return res;
};
const paneText = (): string => panes().map(p => Bun.spawnSync(['tmux', '-S', p.sock, 'capture-pane', '-p', '-t', p.target], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().replace(/\n+$/u, '')).join('\n=====\n');
const envOfFerret = (id: string): Record<string, string> | undefined => {
  for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) {
    try {
      const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
      if (env.includes(`FY_SESSION_ID=${id}`) && env.some(e => e.startsWith('FY_SESSION_TOKEN='))) return Object.fromEntries(env.filter(e => e.includes('=')).map(e => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
    } catch { /* gone */ }
  }
  return undefined;
};
/** Reports that reached the daemon in this ferret's current 60 s window: send probes with its own credential until the first 429. */
const arrivedByLimiter = async (id: string): Promise<{ arrived: number; note: string }> => {
  const env = envOfFerret(id);
  const token = env?.FY_SESSION_TOKEN;
  if (token === undefined) return { arrived: -1, note: 'no harness process with that ferret credential found' };
  let accepted = 0;
  for (let i = 0; i < 40; i++) {
    const r = await fetch('http://localhost/v1/ferrets/hook-event', { unix: join(HOME, 'run/fyd.sock'), method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'turn-done' }) } as RequestInit).catch(() => undefined);
    if (r === undefined) return { arrived: -1, note: 'the daemon did not answer the probe' };
    if (r.status === 429) break;
    if (r.status >= 300) return { arrived: -1, note: `probe answered ${r.status}` };
    accepted++;
  }
  return { arrived: 30 - accepted, note: `${accepted} probes accepted before the first 429` };
};
void arrivedByLimiter;
let proxy: ReturnType<typeof startProxy> | undefined;
const proxyOn = (): void => { proxy = startProxy(HOME); };
const proxyOff = (): void => { proxy?.stop(); proxy = undefined; };
/** What the proxy SAW for one ferret (tied by a one-way hash of its credential): every report, its kind, and the answer's status. */
const arrived = async (id: string): Promise<{ arrived: number; note: string }> => {
  const token = envOfFerret(id)?.FY_SESSION_TOKEN;
  if (token === undefined) return { arrived: -1, note: 'no harness process with that ferret credential found' };
  const mine: Seen[] = (proxy?.seen ?? []).filter(s => s.tok === tokHash(token));
  return { arrived: mine.length, note: mine.map(s => `${s.kind}:${s.status ?? 'no-answer'}${s.muted ? '(muted)' : ''}`).join(', ') };
};
const startCodex = async (name: string, prompt: string): Promise<string> => {
  for (let i = 0; i < 4; i++) {
    const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'codex', mode: process.env.UT_MODE ?? 'auto', runtime, name, prompt });
    if (r.status < 300) return String(r.json?.id ?? '');
    await sleep(6000);
  }
  return '';
};
const transcript = (id: string): string => fy(TREE, ['transcript', id, '--json', '--limit', '80']).out;
const homeInPane = (id: string): string => { const e = envOfFerret(id); return e === undefined ? 'no process found' : `FY_HOME ${e.FY_HOME === undefined ? 'NOT in the pane' : 'is in the pane'}`; };

// ================= r1: Codex, a first ferret, reports
if (ROWS.includes('r1')) {
  out('\n=== ROW 1: Codex — the first ferret 10 s after its start, and what reaches the daemon');
  await stopDaemon('SIGTERM');
  const up2 = await startDaemon('rp2', TREE);
  proxyOn();
  out('  look-through on the daemon socket: ON (run/fyd.sock renamed run/fyd-real.sock; every report written down with kind and answer status, never the credential)');
  out(`  the daemon was started again with the Codex runtime already linked (ready=${up2.ready}); first ferret after ${process.env.UT_FIRST_DELAY ?? '10'} s`);
  await sleep(Number(process.env.UT_FIRST_DELAY ?? '10') * 1000);
  const id = await startCodex('R1-first', 'hi');
  await sleep(10_000);
  const p10 = paneText();
  out(`  first ferret ${id}: 10 s after the start the pane ${/Hooks? need(s)? review|need review|review hooks/i.test(p10) ? 'SHOWS a hooks review question' : 'shows NO "Hooks need review"'}; ${homeInPane(id)}`);
  out(`  pane (last 14 lines): ${p10.split('\n').slice(-14).join(' | ').replace(/\s+/g, ' ').slice(0, 500)}`);
  for (let i = 0; i < 40 && !transcript(id).includes('SYNTHETIC-REPLY'); i++) await sleep(1000);
  await sleep(7000);
  out(`  S1 one turn: reply in the chat: ${transcript(id).includes('SYNTHETIC-REPLY')}; reports that reached the daemon: ${JSON.stringify(await arrived(id))}`);
  out(`  tools the model was offered: ${[...toolNames].join(', ').slice(0, 200)}`);
  // permission question
  { const cur = await call('GET', '/v1/config/file?path=harness-codex.yaml'); const put = await call('PUT', '/v1/config/file', { path: 'harness-codex.yaml', text: 'permissionMode: auto\n', etag: cur.json?.etag ?? '' }); out(`  permissionMode auto: HTTP ${put.status}`); await call('POST', '/v1/config/confirm', {}).catch(() => undefined); }
  const id2 = await startCodex('R1-perm', 'PERM please');
  await sleep(26_000);
  const pp = paneText();
  out(`  S2 model calls that asked for a permission: ${modelLog.filter(m => m.kind === 'perm').length}`);
  out(`  S2 permission: pane ${/Would you like to run|Yes, proceed|approve|Allow/i.test(pp) ? 'shows a question' : 'shows NO question'}; ${homeInPane(id2)}; reports that reached the daemon: ${JSON.stringify(await arrived(id2))}`);
  out(`  S2 panes: ${pp.split('=====').map(x => x.trim().split('\n').slice(-7).join(' / ').replace(/\s+/g, ' ').slice(0, 260)).join(' ## ')}`);
  // compaction
  const id3 = await startCodex('R1-compact', 'hi');
  for (let i = 0; i < 40 && !transcript(id3).includes('SYNTHETIC-REPLY'); i++) await sleep(1000);
  await sleep(7000);
  const before = await arrived(id3);
  // the probe above spent the window's budget: a fresh ferret for the compaction count
  const id4 = await startCodex('R1-compact2', 'hi');
  for (let i = 0; i < 40 && !transcript(id4).includes('SYNTHETIC-REPLY'); i++) await sleep(1000);
  await sleep(7000);
  const s = fy(TREE, ['send', id4, '/compact']);
  out(`  S3 compaction: sent /compact -> ${s.code}`);
  await sleep(16_000);
  out(`  S3 compaction: model asked ${modelLog.filter(m => m.kind === 'compact').length} compaction summaries; reports that reached the daemon (turn + compaction start + end expected 3): ${JSON.stringify(await arrived(id4))}; one-turn ferret read before: ${JSON.stringify(before)}`);
  out(`  pane (last 10 lines): ${paneText().split('\n').slice(-10).join(' | ').replace(/\s+/g, ' ').slice(0, 400)}`);
}

// ================= r9: the daemon is away (stopped / there but silent) while a ferret works
const paneOf = (id: string): { sock: string; target: string } | undefined => {
  const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd*.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
  for (const sock of socks) {
    for (const line of Bun.spawnSync(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index} #{pane_pid}'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '')) {
      const [target, pid] = line.split(' ');
      try {
        if (readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`FY_SESSION_ID=${id}`)) return { sock, target: target ?? '' };
      } catch { /* gone */ }
    }
  }
  return undefined;
};
const shot = (p: { sock: string; target: string }): string => Bun.spawnSync(['tmux', '-S', p.sock, 'capture-pane', '-p', '-t', p.target], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().replace(/\n+$/u, '');
/** Types a prompt into the harness pane itself (the daemon may be away) and returns the seconds until the model was asked AND the pane is idle again; -1 = it never finished in 60 s */
const paneTurn = async (p: { sock: string; target: string }, text: string): Promise<number> => {
  const asked = nModel;
  const t0 = Date.now();
  Bun.spawnSync(['tmux', '-S', p.sock, 'send-keys', '-t', p.target, '-l', text]);
  await sleep(150);
  Bun.spawnSync(['tmux', '-S', p.sock, 'send-keys', '-t', p.target, 'Enter']);
  while (Date.now() - t0 < 60_000) {
    await sleep(100);
    const s = shot(p);
    if (nModel > asked && /Ask Codex to do anything/.test(s) && !/Working \(/.test(s)) return (Date.now() - t0) / 1000;
  }
  return -1;
};
const stats = (xs: number[]): string => (xs.length === 0 ? 'none' : `n=${xs.length} min ${Math.min(...xs).toFixed(2)} s, median ${[...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]?.toFixed(2)} s, max ${Math.max(...xs).toFixed(2)} s${xs.includes(-1) ? ' (a -1 = never finished)' : ''}`);
// UT_SIGSTOP=1: phase C is a literal SIGSTOP of this run's own daemon (pid from its own daemon.pid, checked to be a fyd) instead of the silent look-through
const SIGSTOPMODE = process.env.UT_SIGSTOP === '1';
let stoppedPid = 0;
const muteOn = (): void => { if (!SIGSTOPMODE) { proxy?.mute(true); return; } proxyOff(); const pid = Number(readFileSync(join(process.env.UT_ROOT ?? '.', 'daemon.pid'), 'utf8').trim()); if (/fyd/.test(readFileSync(`/proc/${pid}/cmdline`, 'utf8'))) { process.kill(pid, 'SIGSTOP'); stoppedPid = pid; out(`  C  literal SIGSTOP sent to my own daemon pid ${pid}`); } };
const muteOff = (): void => { if (!SIGSTOPMODE) { proxy?.mute(false); return; } if (stoppedPid > 0) { process.kill(stoppedPid, 'SIGCONT'); out(`  C  SIGCONT sent to pid ${stoppedPid}`); stoppedPid = 0; } proxyOn(); };
process.on('exit', () => { if (stoppedPid > 0) { try { process.kill(stoppedPid, 'SIGCONT'); } catch { /* gone */ } } });
const PANE_ERR = /curl|refused|No such file|timed out|couldn't connect|Failed to connect|hook.*(fail|error)|error:/i;
/** A turn that makes Codex ask a permission: types it, looks at the pane after 8 s (does a question stand there?), answers it with Enter, waits for the idle prompt. */
const paneAsk = async (p: { sock: string; target: string }, text: string): Promise<string> => {
  const asked = nModel;
  Bun.spawnSync(['tmux', '-S', p.sock, 'send-keys', '-t', p.target, '-l', text]);
  await sleep(150);
  Bun.spawnSync(['tmux', '-S', p.sock, 'send-keys', '-t', p.target, 'Enter']);
  await sleep(8000);
  const s = shot(p);
  const q = /Would you like to run|Yes, proceed|Allow|approve/i.test(s);
  Bun.spawnSync(['tmux', '-S', p.sock, 'send-keys', '-t', p.target, 'Enter']);
  const t0 = Date.now();
  while (Date.now() - t0 < 30_000) { await sleep(200); const t = shot(p); if (nModel > asked && /Ask Codex to do anything/.test(t) && !/Working \(/.test(t)) break; }
  const mk = join(process.env.UT_ROOT ?? '.', `marker-${text.split(' ')[1] ?? 'x'}`);
  return `model asked ${nModel - asked} times; a question stood in the pane after 8 s: ${q}; pane error text: ${PANE_ERR.test(s)}; after my Enter the command ran: ${existsSync(mk)}`;
};
if (ROWS.includes('r9')) {
  out('\n=== ROW 9: the daemon is AWAY while a Codex ferret ends turns, compacts, asks a permission');
  await stopDaemon('SIGTERM');
  const up9 = await startDaemon('rp9', TREE);
  proxyOn();
  out(`  daemon started (ready=${up9.ready}); look-through ON`);
  { const cur = await call('GET', '/v1/config/file?path=harness-codex.yaml'); const put = await call('PUT', '/v1/config/file', { path: 'harness-codex.yaml', text: 'permissionMode: auto\n', etag: cur.json?.etag ?? '' }); await call('POST', '/v1/config/confirm', {}).catch(() => undefined); out(`  permissionMode auto (so Codex asks): HTTP ${put.status}`); }
  await sleep(14_000);
  const id = await startCodex('R9', 'hi');
  for (let i = 0; i < 40 && !transcript(id).includes('SYNTHETIC-REPLY'); i++) await sleep(1000);
  await sleep(6000);
  const p = paneOf(id);
  if (p === undefined) { out('  NOT RUN: no pane found for the ferret'); } else {
    const mine = (): Seen[] => (proxy?.seen ?? []).filter(s => s.tok === tokHash(envOfFerret(id)?.FY_SESSION_TOKEN ?? ''));
    // A: the daemon there and answering
    const a: number[] = [];
    for (let i = 0; i < 5; i++) a.push(await paneTurn(p, `hi A${i}`));
    await sleep(5000);
    out(`  A  debug: proxy saw ${proxy?.seen.length ?? -1} hook reports in total, by credential: ${JSON.stringify((proxy?.seen ?? []).reduce<Record<string, number>>((m, s) => { m[s.tok] = (m[s.tok] ?? 0) + 1; return m; }, {}))}; this ferret's credential hash ${tokHash(envOfFerret(id)?.FY_SESSION_TOKEN ?? '')}; FY_HOME ${homeInPane(id)}`);
    out(`  A  daemon UP and answering: seconds per turn ${stats(a)}; reports seen ${mine().map(s => `${s.kind}:${s.status}`).join(', ')}`);
    // B: the daemon stopped for 60 s
    proxyOff();
    await stopDaemon('SIGTERM');
    out(`  B  daemon STOPPED at ${new Date().toISOString().slice(11, 19)} UTC (socket present: ${existsSync(join(HOME, 'run/fyd.sock'))})`);
    const t1 = Date.now();
    const b: number[] = [];
    for (let i = 0; i < 4; i++) b.push(await paneTurn(p, `hi B${i}`));
    b.push(await paneTurn(p, '/compact'));
    const b9 = shot(p);
    out(`  B  permission while stopped: ${await paneAsk(p, 'PERM b')}`);
    out(`  B  while stopped: 4 turns + 1 compaction, seconds ${stats(b)}; pane shows an error line about the report: ${PANE_ERR.test(b9)}; pane alive: ${/Ask Codex to do anything/.test(b9)}`);
    while (Date.now() - t1 < 62_000) await sleep(500);
    const b10 = shot(p);
    out(`  B  after 62 s stopped: pane error text: ${PANE_ERR.test(b10)}; pane tail: ${b10.split('\n').slice(-6).join(' / ').replace(/\s+/g, ' ').slice(0, 300)}`);
    const up10 = await startDaemon('rp9b', TREE);
    proxyOn();
    await sleep(8000);
    const st = await call('GET', `/v1/ferrets/${id}`);
    out(`  B  daemon back (ready=${up10.ready}); ferret state ${String(st.json?.state)}`);
    // C: the daemon there and silent (takes the report, never answers)
    muteOn();
    const c: number[] = [];
    const t2 = Date.now();
    for (let i = 0; i < 4; i++) c.push(await paneTurn(p, `hi C${i}`));
    c.push(await paneTurn(p, '/compact'));
    out(`  C  daemon SILENT (listens, never answers): 4 turns + 1 compaction, seconds ${stats(c)}; reports seen ${mine().filter(s => s.muted).map(s => `${s.kind}:${s.status ?? 'no-answer'}`).join(', ')}; pane error text: ${PANE_ERR.test(shot(p))}`);
    out(`  C  permission while silent: ${await paneAsk(p, 'PERM c')}`);
    while (Date.now() - t2 < 62_000) await sleep(500);
    muteOff();
    out(`  C  after 62 s silent: pane error text: ${PANE_ERR.test(shot(p))}; pane alive: ${/Ask Codex to do anything/.test(shot(p))}`);
    const d: number[] = [];
    for (let i = 0; i < 3; i++) d.push(await paneTurn(p, `hi D${i}`));
    await sleep(4000);
    out(`  D  daemon answering again: seconds ${stats(d)}; reports since the unmute ${mine().filter(s => !s.muted).map(s => `${s.kind}:${s.status}`).join(', ')}`);
  }
}

// ================= p: permission questions — a mode that asks, and the usual mode of a new ferret
const stateDoc = (id: string): Record<string, unknown> | undefined => {
  const dir = join(HOME, 'state/ferrets', id);
  try {
    for (const f of readdirSync(dir).filter(n => n.endsWith('.json'))) {
      try { const d = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown>; if ('turnState' in d || 'turnStateAt' in d) return d; } catch { /* next */ }
    }
  } catch { /* no dir */ }
  return undefined;
};
const argvInfo = (id: string): string => {
  for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) {
    try {
      if (!readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`FY_SESSION_ID=${id}`)) continue;
      const a = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      if (!/codex/.test(a[0] ?? '') && !/codex/.test(a[1] ?? '')) continue;
      const hooks = a.filter(x => /hook/i.test(x));
      return `pid-argv has ${a.length} words, ${hooks.length} mention hooks (${hooks.map(x => x.length).join('+')} chars), ${a.filter(x => x === '-c').length} -c pairs, first word ${(a[0] ?? '').split('/').pop()}`;
    } catch { /* gone */ }
  }
  return 'no codex process found';
};
const setMode = async (perm: 'skip' | 'auto'): Promise<void> => {
  const cur = await call('GET', '/v1/config/file?path=harness-codex.yaml');
  const put = await call('PUT', '/v1/config/file', { path: 'harness-codex.yaml', text: `permissionMode: ${perm}\n`, etag: cur.json?.etag ?? '' });
  await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
  out(`  permissionMode ${perm}: HTTP ${put.status}`);
};
if (ROWS.includes('p')) {
  out(`\n=== ROW P: a Codex permission question (hooks on, look-through on); the ferret is started in mode ${process.env.UT_MODE ?? 'auto'} (auto = autonomous, interactive = the owner drives)`);
  await stopDaemon('SIGTERM');
  const upP = await startDaemon('rpp', TREE);
  proxyOn();
  out(`  daemon started (ready=${upP.ready})`);
  await sleep(14_000);
  const minePerm = (id: string): string => (proxy?.seen ?? []).filter(s => s.tok === tokHash(envOfFerret(id)?.FY_SESSION_TOKEN ?? '')).map(s => `${s.kind}:${s.status}`).join(', ');
  const scenario = async (label: string, mode: 'skip' | 'auto', holdS: number, answer: 'yes' | 'no' | 'none'): Promise<void> => {
    await setMode(mode);
    const tag = label.replace(/\W/g, '');
    const marker = join(process.env.UT_ROOT ?? '.', `marker-${tag}`);
    const id = await startCodex(`P-${tag}`, `PERM ${tag}`);
    const p0 = Date.now();
    out(`  [${label}] codex argv: ${argvInfo(id)}`);
    let pane: { sock: string; target: string } | undefined;
    const line: string[] = [];
    const snaps: string[] = [];
    let lastSnap = '';
    let questionAt = -1;
    for (let t = 0; t <= holdS; t += t < 12 ? 1 : 2) {
      while (Date.now() - p0 < t * 1000) await sleep(100);
      pane ??= paneOf(id);
      const s = pane === undefined ? '' : shot(pane);
      const q = /Would you like to run|Yes, proceed|\(y\)|approve|Allow/i.test(s) && !/Ask Codex to do anything/.test(s.split('\n').slice(-6).join('\n'));
      if (q && questionAt < 0) {
        questionAt = t;
        const list = await call('GET', '/v1/ferrets');
        const arr = (Array.isArray(list.json) ? list.json : (list.json?.ferrets ?? list.json?.items ?? [])) as Record<string, unknown>[];
        const me = arr.find(x => String(x.id) === id);
        const pick = (o: Record<string, unknown> | undefined): string => Object.entries(o ?? {}).filter(([k]) => /turn|state|status|prompt|permission|attention|needs/i.test(k)).map(([k, v]) => `${k}=${JSON.stringify(v).slice(0, 140)}`).join(', ');
        const det = await call('GET', `/v1/ferrets/${id}`);
        out(`  [${label}] while the question stands: list entry: ${pick(me)} ## detail: ${pick(det.json as Record<string, unknown>)} ## list keys: ${me === undefined ? 'no entry (list shape: ' + JSON.stringify(Object.keys((list.json ?? {}) as object)).slice(0, 100) + ')' : Object.keys(me).join(',').slice(0, 300)}`);
      }
      const sn = s.split('\n').slice(-22).join(' / ').replace(/\s+/g, ' ').trim();
      if (sn !== lastSnap && snaps.length < 6) { lastSnap = sn; snaps.push(`@${t}s: ${sn.slice(0, 900)}`); }
      const st = await call('GET', `/v1/ferrets/${id}`);
      const keys = (() => { const d = stateDoc(id); if (d === undefined) return 'no state doc'; return Object.entries(d).filter(([k, v]) => /turn|permission|prompt|dialog|needs/i.test(k) && v !== undefined && !/At$/.test(k)).map(([k, v]) => `${k}=${JSON.stringify(v).slice(0, 80)}`).join(','); })();
      if (t % 10 === 0 || t < 12 || t === holdS || (q && questionAt === t)) line.push(`${t}s state=${String(st.json?.state)} [${keys}] question=${q} marker=${existsSync(marker)} reports=[${minePerm(id)}]`);
    }
    for (const sn of snaps) out(`  [${label}] pane ${sn}`);
    out(`  [${label}] mode ${mode}: timeline ${line.join(' | ')}`);
    if (pane !== undefined) out(`  [${label}] pane tail at ${holdS}s: ${shot(pane).split('\n').slice(-12).join(' / ').replace(/\s+/g, ' ').slice(0, 520)}`);
    if (answer !== 'none' && pane !== undefined) {
      Bun.spawnSync(['tmux', '-S', pane.sock, 'send-keys', '-t', pane.target, ...(answer === 'yes' ? ['y'] : ['n'])]);
      await sleep(1200);
      Bun.spawnSync(['tmux', '-S', pane.sock, 'send-keys', '-t', pane.target, 'Enter']);
      await sleep(9000);
      const st = await call('GET', `/v1/ferrets/${id}`);
      out(`  [${label}] proxy: ${proxyStats.conns} connections, ${proxyStats.unparsedFirst} unparsed, ${proxyStats.nonHook} other`);
      out(`  [${label}] after answering ${answer.toUpperCase()}: marker (command ran) = ${existsSync(marker)}; state=${String(st.json?.state)}; reports=[${minePerm(id)}]; pane tail: ${shot(pane).split('\n').slice(-8).join(' / ').replace(/\s+/g, ' ').slice(0, 360)}`);
    }
  };
  if (process.env.UT_WARDEN === 'off') {
    const cur = await call('GET', '/v1/config/file?path=warden.yaml');
    out(`  warden.yaml read: HTTP ${cur.status}: ${String(cur.json?.text ?? cur.text).replace(/\s+/g, ' ').slice(0, 160)}`);
    const put = await call('PUT', '/v1/config/file', { path: 'warden.yaml', text: String(cur.json?.text ?? '').replace(/^enabled:.*$/m, '') + '\nenabled: false\n', etag: cur.json?.etag ?? '' });
    out(`  Warden OFF (warden.yaml enabled: false): HTTP ${put.status} ${put.status >= 300 ? put.text.slice(0, 200) : ''}`);
    await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
    await sleep(3000);
  } else out('  Warden ON (the default)');
  for (const name of (process.env.UT_PSCEN ?? 'askNo,askYes,usualMode').split(',')) {
    if (name === 'askNo') await scenario('askNo', 'auto', Number(process.env.UT_PHOLD ?? '60'), 'no');
    if (name === 'askYes') await scenario('askYes', 'auto', 14, 'yes');
    if (name === 'usualMode') await scenario('usualMode', 'skip', 20, 'none');
  }
  proxyOff();
}
// ================= d: how long after a daemon start must a Codex ferret wait to report? (PR 4569 declares: not in the first seconds)
if (ROWS.includes('d')) {
  out('\n=== ROW D: first Codex ferret after a daemon start — after how many seconds does it report?');
  for (const delay of (process.env.UT_DELAYS ?? '1,4,7,10,15').split(',').map(Number)) {
    await stopDaemon('SIGTERM');
    const ud = await startDaemon(`rpd${delay}`, TREE);
    proxyOn();
    await sleep(delay * 1000);
    const id = await startCodex(`D${delay}`, 'hi');
    for (let i = 0; i < 40 && !transcript(id).includes('SYNTHETIC-REPLY'); i++) await sleep(1000);
    await sleep(8000);
    const r = await arrived(id);
    out(`  first ferret ${delay} s after the daemon was ready (ready=${ud.ready}): reply ${transcript(id).includes('SYNTHETIC-REPLY')}; reports seen: [${r.note}]`);
    proxyOff();
  }
}


// ================= r8: a ferret started BEFORE the swap (old build), then the daemon is swapped for the joined build
if (ROWS.includes('r8')) {
  out('\n=== ROW 8: Codex ferret started on the OLD build, mid-turn, then the daemon is swapped to the joined build');
  const GREEN = process.env.UT_CBIN as string;
  const OLD = process.env.UT_CBIN_RED as string;
  out(`  old build ${OLD.split('/').pop()?.slice(0, 12)}  ->  new build ${GREEN.split('/').pop()?.slice(0, 12)}`);
  await stopDaemon('SIGTERM');
  process.env.UT_CBIN = OLD;
  const upO = await startDaemon('r8old', TREE);
  proxyOn();
  await sleep(14_000);
  const idle = await startCodex('R8-idle', 'hi');
  for (let i = 0; i < 40 && !transcript(idle).includes('SYNTHETIC-REPLY'); i++) await sleep(1000);
  const mid = await startCodex('R8-mid', 'SLOW45 hi');
  await sleep(10_000);
  const procs = (id: string): string => {
    const names: string[] = [];
    for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) {
      try {
        if (readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`FY_SESSION_ID=${id}`)) names.push(readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').slice(0, 2).join(' ').split('/').pop()?.slice(0, 28) ?? '?');
      } catch { /* gone */ }
    }
    return `${names.length} processes carry its credential: ${[...new Set(names)].join(' | ')}`;
  };
  const stBefore = await call('GET', `/v1/ferrets/${mid}`);
  out(`  OLD daemon (ready=${upO.ready}): mid-turn ferret state=${String(stBefore.json?.state)}; idle ferret replied=${transcript(idle).includes('SYNTHETIC-REPLY')}; FY_HOME mid: ${homeInPane(mid)}; ${procs(mid)}`);
  const modelCallsBefore = nModel;
  proxyOff();
  const t0 = Date.now();
  await stopDaemon('SIGTERM');
  process.env.UT_CBIN = GREEN;
  const upN = await startDaemon('r8new', TREE);
  proxyOn();
  out(`  SWAPPED: new daemon ready=${upN.ready} after ${((Date.now() - t0) / 1000).toFixed(1)} s; ${procs(mid)}`);
  const tl: string[] = [];
  for (let t = 0; t <= 60; t += 3) {
    const st = await call('GET', `/v1/ferrets/${mid}`);
    const done = transcript(mid).includes('SYNTHETIC-REPLY');
    tl.push(`${t}s ${String(st.json?.state)}${done ? '+reply' : ''}`);
    if (done) break;
    await sleep(3000);
  }
  out(`  mid-turn ferret after the swap: ${tl.join(' | ')}`);
  await sleep(4000);
  const count = (id: string): number => (transcript(id).match(/SYNTHETIC-REPLY/g) ?? []).length;
  out(`  mid-turn ferret: reply count in the chat ${count(mid)} (a count of 1 = once); model asked ${nModel - modelCallsBefore} times since the swap; reports seen for it: [${(await arrived(mid)).note}] (expected none: it was launched without FY_HOME)`);
  // new messages to both old ferrets
  for (const [name, id] of [['mid', mid], ['idle', idle]] as const) {
    const s = fy(TREE, ['send', id, `hello ${name} after swap`]);
    await sleep(9000);
    out(`  send to ${name} after swap -> exit ${s.code}; replies now ${count(id)}; state ${String((await call('GET', `/v1/ferrets/${id}`)).json?.state)}; reports seen: [${(await arrived(id)).note}]`);
  }
  // Restart CLI
  const rs = fy(TREE, ['restart', mid]);
  out(`  Restart CLI on the mid ferret -> exit ${rs.code}: ${(rs.out + rs.err).replace(/\s+/g, ' ').slice(0, 160)}`);
  await sleep(16_000);
  out(`  after Restart CLI: ${homeInPane(mid)}; ${procs(mid)}; state ${String((await call('GET', `/v1/ferrets/${mid}`)).json?.state)}`);
  const before = count(mid);
  fy(TREE, ['send', mid, 'hello after restart']);
  await sleep(10_000);
  out(`  message after Restart CLI: replies ${before} -> ${count(mid)}; reports seen for it: [${(await arrived(mid)).note}]`);
  proxyOff();
}
// ================= x: does every Codex ferret report? N starts, with or without a config write just before
if (ROWS.includes('x')) {
  out('\n=== ROW X: repeated Codex ferret starts, reports per ferret');
  await stopDaemon('SIGTERM');
  const ux = await startDaemon('rpx', TREE);
  proxyOn();
  out(`  daemon ready=${ux.ready}; waiting 14 s`);
  await sleep(14_000);
  const n = Number(process.env.UT_XN ?? '6');
  for (let k = 1; k <= n; k++) {
    if (process.env.UT_XPUT === '1') await setMode(k % 2 === 0 ? 'skip' : 'auto');
    const id = await startCodex(`X${k}`, 'hi');
    for (let i = 0; i < 40 && !transcript(id).includes('SYNTHETIC-REPLY'); i++) await sleep(1000);
    await sleep(6000);
    const r = await arrived(id);
    const pn = paneOf(id);
    out(`  ferret ${k}: reply ${transcript(id).includes('SYNTHETIC-REPLY')}; ${homeInPane(id)}; hook overlay in argv: ${/[1-9]\d* mention hooks|1 mention hooks/.test(argvInfo(id)) && !/ 0 mention hooks/.test(argvInfo(id))}; question in pane: ${pn === undefined ? '?' : QUESTION.test(shot(pn))}; reports [${r.note}]; proxy: ${proxyStats.conns} connections, ${proxyStats.unparsedFirst} unparsed, ${proxyStats.nonHook} other requests`);
  }
  proxyOff();
}


// ================= r4: starts — quiet and busy, first message once, no question in the pane
if (ROWS.includes('r4')) {
  out('\n=== ROW 4: Codex starts, quiet and busy: the first message once, no question in the pane');
  await stopDaemon('SIGTERM');
  const u4 = await startDaemon('rp4', TREE);
  proxyOn();
  await sleep(14_000);
  out(`  daemon ready=${u4.ready}; ${process.env.UT_N4 ?? '10'} quiet starts, then ${process.env.UT_N4 ?? '10'} busy starts (4 CPU burners of my own + one slow ferret mid-turn)`);
  const results: Record<string, { once: number; question: number; reported: number; total: number; secs: number[] }> = { quiet: { once: 0, question: 0, reported: 0, total: 0, secs: [] }, busy: { once: 0, question: 0, reported: 0, total: 0, secs: [] } };
  const burners: ReturnType<typeof Bun.spawn>[] = [];
  const oneStart = async (kind: 'quiet' | 'busy', k: number): Promise<void> => {
    const r = results[kind] as (typeof results)['quiet'];
    const asked = nModel;
    const t0 = Date.now();
    const id = await startCodex(`${kind}${k}`, 'hi');
    let reply = false;
    for (let i = 0; i < 60 && !reply; i++) { reply = transcript(id).includes('SYNTHETIC-REPLY'); if (!reply) await sleep(500); }
    r.secs.push((Date.now() - t0) / 1000);
    await sleep(5000);
    const tr = transcript(id);
    const firsts = (tr.match(/turn-001\.md/g) ?? []).length;
    const pane = paneOf(id);
    const q = pane === undefined ? false : QUESTION.test(shot(pane));
    let rep = (await arrived(id)).arrived;
    const ov = /[1-9]\d* mention hooks/.test(argvInfo(id)) || / 1 mention hooks/.test(argvInfo(id));
    let late = false;
    if (rep === 0) { await sleep(10_000); rep = (await arrived(id)).arrived; late = rep > 0; }
    r.total++;
    if (reply && nModel - asked === 1 && firsts <= 2) r.once++; // the transcript names the file once in the message and may repeat it in the harness's own echo: counted by the model's requests (exactly 1) too
    if (q) r.question++;
    if (rep > 0) r.reported++;
    out(`  ${kind} ${k}: reply ${reply}; model asked ${nModel - asked} time(s) for this start; transcript mentions of the first message ${firsts}; question in pane ${q}; hook overlay in the launch ${ov}; reports ${rep}${late ? ' (arrived late, after 15 s)' : ''}; ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  };
  const n4 = Number(process.env.UT_N4 ?? '10');
  for (let k = 1; k <= n4; k++) await oneStart('quiet', k);
  for (let i = 0; i < 4; i++) burners.push(Bun.spawn(['nice', '-n', '19', 'sh', '-c', 'while :; do :; done'], { stdout: 'ignore', stderr: 'ignore' }));
  await startCodex('slow', 'SLOW40 hi');
  for (let k = 1; k <= n4; k++) await oneStart('busy', k);
  for (const b of burners) b.kill();
  for (const kind of ['quiet', 'busy'] as const) {
    const r = results[kind] as (typeof results)['quiet'];
    out(`  ${kind.toUpperCase()}: ${r.total} starts; first message exactly once (1 model request) ${r.once}/${r.total}; question in the pane ${r.question}/${r.total}; reported ${r.reported}/${r.total}; seconds to the reply ${stats(r.secs)}`);
  }
  proxyOff();
}

// ================= r6: two daemons on one server — each ferret's `fy` asks its OWN daemon
if (ROWS.includes('r6f')) {
  // the FOREIGN daemon: default port 7457 (the port a pane's `fy` falls back to), holds a ferret named FOREIGN6 for 200 s
  await stopDaemon('SIGTERM');
  const uf = await startDaemon('rp6f', TREE);
  out(`  foreign daemon ready=${uf.ready} on port ${process.env.UT_PORT}`);
  await sleep(14_000);
  const fid = await startCodex('FOREIGN6', 'hi');
  out(`  foreign ferret ${fid} started; holding for ${process.env.UT_HOLD ?? '200'} s`);
  await sleep(Number(process.env.UT_HOLD ?? '200') * 1000);
}
if (ROWS.includes('r6')) {
  out('\n=== ROW 6: a ferret\'s `fy` asks its OWN daemon (a foreign daemon runs on the default port 7457 on this server)');
  const fyLink = join(BIN, 'fy');
  if (!existsSync(fyLink)) symlinkSync(join(process.env.UT_CBIN as string, 'fy'), fyLink);
  await stopDaemon('SIGTERM');
  const u6 = await startDaemon('rp6', TREE);
  proxyOn();
  await sleep(14_000);
  out(`  my daemon ready=${u6.ready} on port ${process.env.UT_PORT}; the foreign one on 7457 listens: ${Bun.spawnSync(['sh', '-c', 'ss -ltn | grep -c ":7457 "'], { stdout: 'pipe' }).stdout.toString().trim()}`);
  // the model asks the ferret's shell to run `fy ls` and write what came back
  const id = await startCodex('R6-mine', 'FYPROBE six');
  await sleep(26_000);
  const mk = join(process.env.UT_ROOT ?? '.', 'fyprobe-six.txt');
  const text = existsSync(mk) ? readFileSync(mk, 'utf8') : '(no probe file: the command did not run)';
  out(`  probe output (names only): ${text.replace(/\s+/g, ' ').slice(0, 700)}`);
  out(`  the probe saw my ferret R6-mine: ${/R6-mine/i.test(text)}; saw the foreign FOREIGN6: ${/FOREIGN6/i.test(text)}; FY_HOME in the pane: ${homeInPane(id)}`);
  out(`  daemon requests my look-through saw from that pane's fy (other than reports): ${proxyStats.nonHook}`);
  proxyOff();
}

// ================= a1: a real Codex ferret raises an ask with `fy agenda add` in its own shell; it is answered (an option, then own words): arrives exactly once, the ferret goes on
if (ROWS.includes('a1')) {
  out('\n=== A1 (Codex): the ferret raises an ask in its own shell; answered by option, then by own words');
  for (const nm of ['board', 'agenda']) out('  plugin on ' + nm + ': ' + fy(TREE, ['plugin', 'on', nm, '--no-restart']).code);
  await stopDaemon('SIGTERM');
  const u1 = await startDaemon('rpa1', TREE);
  await sleep(14_000);
  out('  daemon ready=' + u1.ready + '; build ' + (process.env.UT_CBIN as string).split('/').pop());
  const fyLink = join(BIN, 'fy');
  rmSync(fyLink, { force: true }); symlinkSync(join(process.env.UT_CBIN as string, 'fy'), fyLink);
  for (const [tag, kind, answerFlags] of [['one', 'choice', ['--choice', 'Alpha']], ['two', 'reply', ['--answer', 'ANSWER-OWN-WORDS-twotwo']]] as const) {
    const id = await startCodex('A1-' + tag, 'ASKFY ' + tag + ' ' + kind);
    let raise = ''; const rf = join(process.env.UT_ROOT ?? '.', 'a1-raise-' + tag + '.txt');
    for (let i = 0; i < 30; i++) { if (existsSync(rf)) { raise = readFileSync(rf, 'utf8'); if (raise.trim() !== '') break; } await sleep(2000); }
    out('  [' + tag + '] raised: ' + raise.replace(/\s+/g, ' ').slice(0, 200));
    await sleep(3000);
    const open = fy(TREE, ['agenda', 'open']);
    out('  [' + tag + '] agenda open: ' + (open.out + open.err).replace(/\s+/g, ' ').slice(0, 400));
    const itemId = /\^?([A-Z]\d+)\b/.exec(raise + ' ' + open.out)?.[0] ?? '';
    const before = userLog.length;
    const done = fy(TREE, ['agenda', 'done', itemId, '--session', id, ...answerFlags]);
    out('  [' + tag + '] answer: fy agenda done ' + itemId + ' ' + answerFlags.join(' ') + ' -> exit ' + done.code + ' ' + (done.out + done.err).replace(/\s+/g, ' ').slice(0, 160));
    await sleep(25_000);
    const fresh = userLog.slice(before);
    out('  [' + tag + '] new prompts the model was asked for after the answer: ' + fresh.length);
    for (const f of fresh) out('     - ' + f.text.replace(/\s+/g, ' ').slice(-220));
    const token = tag === 'one' ? 'Alpha' : 'ANSWER-OWN-WORDS-twotwo';
    out('  [' + tag + '] prompts naming the answer ("' + token + '"): ' + fresh.filter(f => f.text.includes(token)).length + ' (exactly 1 wanted)');
    const tr = fy(TREE, ['transcript', id, '--json', '--limit', '60']);
    out('  [' + tag + '] answer word in the ferret transcript: ' + (tr.out.split(token).length - 1) + ' time(s); replies ' + (tr.out.split('SYNTHETIC-REPLY').length - 1) + '; state ' + fy(TREE, ['ps']).out.replace(/\s+/g, ' ').slice(0, 150));
    const after = fy(TREE, ['agenda', 'open']);
    out('  [' + tag + '] agenda open after: ' + (after.out + after.err).replace(/\s+/g, ' ').slice(0, 160));
  }
}

// ================= r7: 30 reports in a minute — the daemon stays quick, nothing else is held up
if (ROWS.includes('r7')) {
  out('\n=== ROW 7: a burst of reports for one ferret while another ferret works');
  await stopDaemon('SIGTERM');
  const u7 = await startDaemon('rp7', TREE);
  await sleep(14_000);
  const a = await startCodex('R7-a', 'hi');
  const b = await startCodex('R7-b', 'hi');
  for (let i = 0; i < 40 && !(transcript(a).includes('SYNTHETIC-REPLY') && transcript(b).includes('SYNTHETIC-REPLY')); i++) await sleep(1000);
  await sleep(3000);
  const tokenA = envOfFerret(a)?.FY_SESSION_TOKEN;
  const lat = async (n: number, gapMs: number): Promise<number[]> => {
    const xs: number[] = [];
    for (let i = 0; i < n; i++) { const t0 = performance.now(); await call('GET', `/v1/ferrets/${b}`); xs.push(performance.now() - t0); await sleep(gapMs); }
    return xs;
  };
  const q = (xs: number[], p: number): string => [...xs].sort((x, y) => x - y)[Math.min(xs.length - 1, Math.floor(xs.length * p))]?.toFixed(1) ?? '?';
  const base = await lat(40, 50);
  out(`  daemon ready=${u7.ready}; baseline GET latency (ms, n=${base.length}): p50 ${q(base, 0.5)}, p95 ${q(base, 0.95)}, max ${Math.max(...base).toFixed(1)}`);
  let accepted = 0, limited = 0, other = 0;
  const burst = (async (): Promise<void> => {
    for (let i = 0; i < 45; i++) {
      const r = await fetch('http://localhost/v1/ferrets/hook-event', { unix: join(HOME, 'run/fyd.sock'), method: 'POST', headers: { authorization: `Bearer ${tokenA}`, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'turn-done' }) } as RequestInit).catch(() => undefined);
      if (r?.status === 202) accepted++; else if (r?.status === 429) limited++; else other++;
      await sleep(400);
    }
  })();
  const during = await lat(150, 100);
  await burst;
  out(`  45 reports in ~18 s for ferret A: accepted 202 = ${accepted}, refused 429 = ${limited}, other = ${other}`);
  out(`  GET latency DURING the burst (ms, n=${during.length}): p50 ${q(during, 0.5)}, p95 ${q(during, 0.95)}, max ${Math.max(...during).toFixed(1)}`);
  const t0 = Date.now();
  const s = fy(TREE, ['send', b, 'hello during burst']);
  for (let i = 0; i < 60 && (transcript(b).match(/SYNTHETIC-REPLY/g) ?? []).length < 2; i++) await sleep(250);
  out(`  another ferret B answered a message sent right after the burst in ${((Date.now() - t0) / 1000).toFixed(1)} s (send exit ${s.code}); its replies ${(transcript(b).match(/SYNTHETIC-REPLY/g) ?? []).length}`);
}
// ================= r7b: dominik's question: when the report limiter is FULL (30 a minute), is a REAL turn-done or permission report refused, and does the ferret then stay 'working' (record state / turnState)?
if (ROWS.includes('r7b')) {
  out('\n=== ROW 7b: a real turn-done and a real permission question while the 30-a-minute limiter of that ferret is full');
  await stopDaemon('SIGTERM');
  const u7b = await startDaemon('rp7b', TREE);
  proxyOn();
  await sleep(14_000);
  await setMode('auto');
  const a = await startCodex('R7B-a', 'hi');
  for (let i = 0; i < 40 && !transcript(a).includes('SYNTHETIC-REPLY'); i++) await sleep(1000);
  await sleep(4000);
  const tokenA = envOfFerret(a)?.FY_SESSION_TOKEN;
  const fill = async (): Promise<string> => {
    let acc = 0, lim = 0, oth = 0;
    for (let i = 0; i < 34; i++) {
      const r = await fetch('http://localhost/v1/ferrets/hook-event', { unix: join(HOME, 'run/fyd.sock'), method: 'POST', headers: { authorization: `Bearer ${tokenA}`, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'turn-done' }) } as RequestInit).catch(() => undefined);
      if (r?.status === 202) acc++; else if (r?.status === 429) lim++; else oth++;
      await sleep(60);
    }
    return `accepted ${acc}, refused 429 ${lim}, other ${oth}`;
  };
  const view = async (): Promise<string> => `${String((await call('GET', `/v1/ferrets/${a}`)).json?.state)}/${String(stateDoc(a)?.turnState ?? '-')}`;
  const mineSeen = (since: number): string => (proxy?.seen ?? []).filter(s => s.tok === tokHash(tokenA ?? '') && s.at >= since).map(s => `${s.kind}:${s.status ?? 'none'}`).join(', ');
  out(`  daemon ready=${u7b.ready}; ferret ${a} idle; limiter filled by my own turn-done calls: ${await fill()}`);
  const t1 = Date.now();
  out(`  fy send 'SLOW6 hi' (a real turn of about 6 s that ends INSIDE the same minute) -> ${fy(TREE, ['send', a, 'SLOW6 hi']).code}`);
  const tl1: string[] = [];
  for (let t = 0; t <= 40; t += 2) { tl1.push(`${t}s ${await view()}`); await sleep(2000); }
  out(`  A real turn-done while full: record state/turnState: ${tl1.join(' | ')}`);
  out(`  reports for it since the send (kind:status; 429 = refused): ${mineSeen(t1)}; reply count ${(transcript(a).match(/SYNTHETIC-REPLY/g) ?? []).length}`);
  await sleep(Math.max(0, 70_000 - (Date.now() - t1)));
  out(`  limiter refilled by my own calls again: ${await fill()}`);
  const t2 = Date.now();
  out(`  fy send 'PERM r7b' (permission question, mode ${process.env.UT_MODE ?? 'auto'}) -> ${fy(TREE, ['send', a, 'PERM r7b']).code}`);
  const tl2: string[] = [];
  for (let t = 0; t <= 24; t += 2) { const p = paneOf(a); const q = p !== undefined && /Would you like to run|Yes, proceed/i.test(shot(p)); tl2.push(`${t}s ${await view()} q=${q}`); await sleep(2000); }
  out(`  A real permission question while full: ${tl2.join(' | ')}`);
  out(`  reports for it since the send (kind:status): ${mineSeen(t2)}`);
  const sd = stateDoc(a);
  out(`  state document now: turnState=${String(sd?.turnState)} permissionRequest=${JSON.stringify(sd?.permissionRequest ?? null).slice(0, 120)}`);
  proxyOff();
}

// ================= h4726: PR 4726 — every command that needs an answer asks at a terminal (No = nothing done); in a pipe, with --json, with stderr redirected and inside a ferret it never hangs
if (ROWS.includes('h4726')) {
  out('\n=== H 4726: commands that need an answer, on a real daemon with made-up data (real Codex ferret, real pty)');
  const { envFor } = await import('./lib.ts');
  for (const nm of ['board', 'agenda']) { const pr = fy(TREE, ['plugin', 'on', nm, '--no-restart']); out('  plugin on ' + nm + ': ' + pr.code + ' ' + (pr.out + pr.err).replace(/\s+/g, ' ').slice(0, 200)); }
  for (const nm of ['board', 'agenda']) out('  plugin on ' + nm + ': ' + fy(TREE, ['plugin', 'on', nm, '--no-restart']).code);
  await stopDaemon('SIGTERM');
  const u = await startDaemon('h4726', TREE);
  { const fl = join(BIN, 'fy'); rmSync(fl, { force: true }); symlinkSync(join(process.env.UT_CBIN as string, 'fy'), fl); }
  out(`  daemon ready=${u.ready}; build ${(process.env.UT_CBIN as string).split('/').pop()?.slice(0, 12)}`);
  await sleep(14_000);
  const FY = join(process.env.UT_CBIN as string, 'fy');
  const clean = (s: string): string => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '').replace(/\r/g, '').replace(/\s+/g, ' ').trim();
  const sec = fy(TREE, ['secret', 'set', 'H_SECRET'], 'made-up-secret-value-1');
  const mkLogin = (id: string): string => { const r = fy(TREE, ['login', 'add', 'claude-code', '--id', id, '--preset', 'custom-gateway', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:H_SECRET}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:1/x-${id}`]); return `${id} -> ${r.code} ${r.code === 0 ? '' : (r.out + r.err).replace(/\s+/g, ' ').slice(0, 260)}`; };
  out(`  setup: secret ${sec.code}; logins ${['l-a', 'l-b', 'l-c', 'l-d', 'l-e', 'l-f'].map(mkLogin).join(', ')}`);
  for (const n of ['spare1', 'spare2', 'spare3', 'spare4', 'spare5']) { const ra = fy(TREE, ['runtime', 'add', n, '--login', 'l-a', '--profile', 'ferretry-claude', '--yes', '--add-another']); out(`  runtime add ${n}: ${ra.code} ${ra.code === 0 ? '' : (ra.out + ra.err).replace(/\s+/g, ' ').slice(0, 220)}`); }
  await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
  const has = (kind: 'runtime' | 'login', name: string): boolean => new RegExp(`(^|\\s)${name}(\\s|$)`, 'm').test(fy(TREE, [kind, 'ls']).out);
  const hashTree = (): string => Bun.spawnSync(['bash', '-c', `cd ${HOME} && find config -type f 2>/dev/null | sort | xargs sha256sum 2>/dev/null | sha256sum | cut -c1-12`], { stdout: 'pipe' }).stdout.toString().trim();
  type Pty = { screen: string; asked: boolean; code: number | null; ms: number };
  const atPty = async (args: string[], asks: RegExp, answer: string | undefined, o: { stderrTo?: string; extra?: Record<string, string>; timeoutMs?: number } = {}): Promise<Pty> => {
    let screen = ''; let asked = false; const t0 = Date.now();
    const argv = o.stderrTo === undefined ? [FY, ...args] : ['bash', '-c', `exec "${FY}" ${args.map(a => `'${a}'`).join(' ')} 2>${o.stderrTo}`];
    const child = Bun.spawn(argv, {
      cwd: PROJ, env: { ...envFor(), ...(o.extra ?? {}) }, timeout: o.timeoutMs ?? 20_000, killSignal: 'SIGKILL',
      terminal: { cols: 200, rows: 40, data: (term, chunk) => { screen += new TextDecoder().decode(chunk); if (!asked && answer !== undefined && asks.test(clean(screen))) { asked = true; term.write(answer + '\r'); } } },
    });
    const code = await child.exited;
    return { screen: clean(screen), asked, code, ms: Date.now() - t0 };
  };
  const piped = async (args: string[], extra: string[] = []): Promise<Pty> => {
    const t0 = Date.now();
    const child = Bun.spawn(['bash', '-c', `"${FY}" ${[...args, ...extra].map(a => `'${a}'`).join(' ')} < /dev/null 2>&1 | cat`], { cwd: PROJ, env: envFor(), timeout: 20_000, killSignal: 'SIGKILL', stdout: 'pipe', stderr: 'pipe' });
    const text = await new Response(child.stdout).text(); const code = await child.exited;
    return { screen: clean(text), asked: false, code, ms: Date.now() - t0 };
  };
  const line = (label: string, r: Pty, extra = ''): void => out(`  [${label}] exit ${r.code} in ${(r.ms / 1000).toFixed(1)} s; answered ${r.asked}; ${extra}screen: ${r.screen.slice(0, 330)}`);
  // 1) fy runtime rm
  out('\n  --- fy runtime rm <name>  (Runtimes)');
  let h0 = hashTree();
  let r = await atPty(['runtime', 'rm', 'spare1'], /\[y\/N\]|Type "|\(y\/n\)|confirm/i, 'n'); line('at a terminal, answer n', r, `spare1 still there: ${has('runtime', 'spare1')}; config hash same: ${hashTree() === h0}; `);
  r = await piped(['runtime', 'rm', 'spare2']); line('stdout piped, stdin /dev/null', r, `spare2 still there: ${has('runtime', 'spare2')}; `);
  r = await atPty(['runtime', 'rm', 'spare2', '--json'], /\[y\/N\]|Type "/i, 'n', { timeoutMs: 12_000 }); line('at a terminal with --json', r, `spare2 still there: ${has('runtime', 'spare2')}; `);
  r = await atPty(['runtime', 'rm', 'spare2'], /\[y\/N\]|Type "/i, 'n', { stderrTo: '/dev/null', timeoutMs: 12_000 }); line('at a terminal, stderr redirected', r, `spare2 still there: ${has('runtime', 'spare2')}; `);
  r = await atPty(['runtime', 'rm', 'spare3'], /\[y\/N\]|Type "|\(y\/n\)|confirm/i, 'y'); line('at a terminal, answer y', r, `spare3 gone: ${!has('runtime', 'spare3')}; `);
  // 2) fy login rm
  out('\n  --- fy login rm <id>  (Logins)');
  h0 = hashTree();
  r = await atPty(['login', 'rm', 'l-d'], /\[y\/N\]|Type "|\(y\/n\)|confirm/i, 'n'); line('at a terminal, answer n', r, `l-d still there: ${has('login', 'l-d')}; config hash same: ${hashTree() === h0}; `);
  r = await piped(['login', 'rm', 'l-e']); line('stdout piped, stdin /dev/null', r, `l-e still there: ${has('login', 'l-e')}; `);
  r = await atPty(['login', 'rm', 'l-f'], /\[y\/N\]|Type "|\(y\/n\)|confirm/i, 'y'); line('at a terminal, answer y', r, `l-f gone: ${!has('login', 'l-f')}; `);
  // 3) fy secret set (hidden)
  out('\n  --- fy secret set MADE_UP  (Vault; the value is hidden)');
  r = await atPty(['secret', 'set', 'H_HIDDEN'], /value|secret|paste|enter/i, 'made-up-typed-value-9'); line('at a terminal, a value typed', r, `value visible on the screen: ${r.screen.includes('made-up-typed-value-9')}; secret listed: ${/H_HIDDEN/.test(fy(TREE, ['secret', 'ls']).out)}; `);
  r = await piped(['secret', 'set', 'H_HIDDEN2']); line('stdout piped, stdin /dev/null', r, `secret listed: ${/H_HIDDEN2/.test(fy(TREE, ['secret', 'ls']).out)}; `);
  // 4) fy agenda clear --agents with a real ask raised by a real Codex ferret
  out('\n  --- fy agenda clear --agents  (Agenda)');
  const ak = await startCodex('H-ASK', 'ASKFY h1 choice');
  for (let i = 0; i < 30 && !existsSync(join(process.env.UT_ROOT ?? '.', 'a1-raise-h1.txt')); i++) await sleep(2000);
  await sleep(3000);
  const openBefore = fy(TREE, ['agenda', 'open']).out.replace(/\s+/g, ' ').slice(0, 200);
  out(`  open asks before: ${openBefore}`);
  r = await atPty(['agenda', 'clear', '--agents'], /\[y\/N\]|\(y\/n\)/i, 'n'); line('at a terminal, answer n', r, `open asks after: ${fy(TREE, ['agenda', 'open']).out.replace(/\s+/g, ' ').slice(0, 160)}; `);
  r = await piped(['agenda', 'clear', '--agents']); line('stdout piped, stdin /dev/null', r, `open asks after: ${fy(TREE, ['agenda', 'open']).out.replace(/\s+/g, ' ').slice(0, 160)}; `);
  // 4b) fy mcp rm
  out('\n  --- fy mcp rm <name>  (Registry / MCP items)');
  for (const m of ['mcp-n', 'mcp-p', 'mcp-y']) { const ma = fy(TREE, ['mcp', 'add', m, '--command', 'true', '--yes']); out(`  mcp add ${m}: ${ma.code} ${ma.code === 0 ? '' : (ma.out + ma.err).replace(/\s+/g, ' ').slice(0, 200)}`); }
  const hasM = (n: string): boolean => { try { return readdirSync(join(HOME, 'config/mcp')).some(x => x.includes(n)); } catch { return false; } };
  out('  config/mcp holds: ' + (() => { try { return readdirSync(join(HOME, 'config/mcp')).join(', '); } catch { return '(no folder)'; } })());
  r = await atPty(['mcp', 'rm', 'mcp-n'], /\[y\/N\]|Type "|\(y\/n\)/i, 'n'); line('at a terminal, answer n', r, `mcp-n still there: ${hasM('mcp-n')}; `);
  r = await piped(['mcp', 'rm', 'mcp-p']); line('stdout piped, stdin /dev/null', r, `mcp-p still there: ${hasM('mcp-p')}; `);
  r = await atPty(['mcp', 'rm', 'mcp-y'], /\[y\/N\]|Type "|\(y\/n\)/i, 'y'); line('at a terminal, answer y', r, `mcp-y gone: ${!hasM('mcp-y')}; `);
  // 5) inside a ferret: the same commands run by a real ferret's own shell
  out('\n  --- inside a ferret (a real Codex ferret runs each command in its own shell; the file shows how it ended; EXIT 124 = it hung and was cut at 25 s)');
  const inside = async (k: string, cmd: string): Promise<void> => {
    const fid = await startCodex('H-INSIDE-' + k, 'RUNSH ' + k + ' :: ' + Buffer.from(cmd).toString('base64'));
    void fid;
    const f = join(process.env.UT_ROOT ?? '.', `runsh-${k}.txt`);
    for (let i = 0; i < 45 && !(existsSync(f) && /EXIT \d+/.test(readFileSync(f, 'utf8'))); i++) await sleep(1000);
    out(`  [inside ferret: ${cmd}] ${existsSync(f) ? clean(readFileSync(f, 'utf8')).slice(0, 360) : '(no output file: the ferret did not run it)'}`);
  };
  await inside('a', 'fy runtime rm spare4');
  await inside('b', 'fy login rm l-c');
  await inside('c', 'fy agenda clear --agents');
  out(`  after those: spare4 still there ${has('runtime', 'spare4')}; l-c still there ${has('login', 'l-c')}; open asks: ${fy(TREE, ['agenda', 'open']).out.replace(/\s+/g, ' ').slice(0, 120)}`);
  void ak;
}

// ================= k5: raw screen of the Codex approval question: short / three-line / long command, with and without the model's reason, widths 45 80 120
if (ROWS.includes('k5')) {
  const ver = Bun.spawnSync([process.env.CODEX_SIT_BINARY ?? 'codex', '--version'], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString().trim().replace(/[^0-9.]/g, '') || 'unknown';
  out('\n=== K5: Codex ' + ver + ' approval question, raw capture-pane');
  await setMode('auto');
  const dir = join(process.env.UT_ROOT ?? '.', 'perm-card'); mkdirSync(dir, { recursive: true });
  const scrub = (s: string): string => [PROJ, process.env.UT_ROOT ?? '@@', USER_HOME, HOME].filter(x => x.length > 3).reduce((acc, p) => acc.split(p).join('/work/project'), s).replace(/\/home\/[a-z0-9_-]+/g, '/home/user');
  for (const [kname, kc] of [['short', 'S'], ['three', 'T'], ['long', 'L']] as const) for (const [wname, extra] of [['why', ''], ['nowhy', ' NOWHY']] as const) {
    const id = await startCodex('K5-' + kname + '-' + wname, 'PERM' + kc + ' ' + kname + wname + extra);
    let seen = false;
    for (let i = 0; i < 30 && !seen; i++) { await sleep(2000); const p = paneOf(id); const s = p === undefined ? '' : shot(p); seen = /Would you like to run|Yes, proceed|Do you want/i.test(s); }
    const p = paneOf(id);
    out('  [' + kname + ' ' + wname + '] question seen=' + seen);
    for (const w of [45, 80, 120]) {
      if (p !== undefined) Bun.spawnSync(['tmux', '-S', p.sock, 'resize-window', '-t', p.target, '-x', String(w), '-y', '50']);
      await sleep(3500);
      const raw = p === undefined ? '' : Bun.spawnSync(['tmux', '-S', p.sock, 'capture-pane', '-p', '-t', p.target], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString();
      writeFileSync(join(dir, 'codex-' + ver + '-' + kname + '-' + wname + '-' + w + 'col.txt'), scrub(raw));
      if (w === 120) out('  [' + kname + ' ' + wname + '] rows: ' + raw.split('\n').filter(l => /^\s*[›>]?\s*[1-4]\. /.test(l)).map(l => l.trim()).join(' | ').slice(0, 300));
    }
    if (p !== undefined) Bun.spawnSync(['tmux', '-S', p.sock, 'send-keys', '-t', p.target, 'Escape']);
    await sleep(1500);
  }
  out('  files in ' + dir);
}

// ================= xl: daemon starts under CPU load — does the first Codex ferret get its report hooks?
if (ROWS.includes('xl')) {
  out('\n=== ROW XL: daemon start under load (my own CPU burners), then a Codex ferret after 14 s: hooks overlay and reports');
  const nb = Number(process.env.UT_BURN ?? '8');
  const burners: ReturnType<typeof Bun.spawn>[] = [];
  for (let i = 0; i < nb; i++) burners.push(Bun.spawn(['nice', '-n', '19', 'sh', '-c', 'while :; do :; done'], { stdout: 'ignore', stderr: 'ignore' }));
  out(`  ${nb} CPU burners of my own running; server load now ${readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).join(' ')}; cores ${Bun.spawnSync(['nproc'], { stdout: 'pipe' }).stdout.toString().trim()}`);
  for (let k = 1; k <= Number(process.env.UT_XLN ?? '4'); k++) {
    await stopDaemon('SIGTERM');
    const ux = await startDaemon(`rpxl${k}`, TREE);
    proxyOn();
    await sleep(Number(process.env.UT_XLDELAY ?? '14') * 1000);
    const id = await startCodex(`XL${k}`, 'hi');
    for (let i = 0; i < 40 && !transcript(id).includes('SYNTHETIC-REPLY'); i++) await sleep(1000);
    await sleep(6000);
    const pq = paneOf(id);
    out(`  start ${k}: daemon ready=${ux.ready}; question in pane: ${pq === undefined ? '?' : QUESTION.test(shot(pq))}; codex argv: ${argvInfo(id)}; reports [${(await arrived(id)).note}]`);
    proxyOff();
  }
  for (const b of burners) b.kill();
}

// ================= r5: stop, resume, Restart CLI, daemon restart in the middle of a turn — what the state says, second by second
if (ROWS.includes('r5')) {
  out('\n=== ROW 5: Codex — state (record state / turnState) while a turn is interrupted');
  await stopDaemon('SIGTERM');
  const u5 = await startDaemon('rp5', TREE);
  proxyOn();
  await sleep(14_000);
  const turnOf = (id: string): string => String(stateDoc(id)?.turnState ?? '-');
  const replies = (id: string): number => (transcript(id).match(/SYNTHETIC-REPLY/g) ?? []).length;
  const watch = async (label: string, id: string, secs: number, baseReplies: number): Promise<void> => {
    const tl: string[] = [];
    let needs = 0;
    let replyAt = -1;
    let calmAt = -1;
    for (let s = 0; s <= secs; s += 2) {
      const st = String((await call('GET', `/v1/ferrets/${id}`).catch(() => ({ json: { state: 'daemon-away' } }))).json?.state);
      const ts = turnOf(id);
      if (ts === 'needs-input') needs++;
      if (replyAt < 0 && replies(id) > baseReplies) replyAt = s;
      if (replyAt >= 0 && calmAt < 0 && ts !== 'working' && st !== 'working') calmAt = s;
      if (s % 4 === 0) tl.push(`${s}s ${st}/${ts}`);
      await sleep(2000);
    }
    out(`  ${label}: ${tl.join(' | ')}`);
    out(`  ${label}: samples saying needs-input (waiting) while no question was asked: ${needs}; reply seen at ${replyAt} s; state back to idle/your-turn at ${calmAt} s (${replyAt >= 0 && calmAt >= 0 ? calmAt - replyAt : 'n/a'} s after the reply); replies now ${replies(id)}`);
  };
  out(`  daemon ready=${u5.ready}`);
  // a) Stop then resume in the middle of a turn
  const a = await startCodex('R5-stop', 'SLOW25 hi');
  await sleep(6000);
  out(`  stop mid-turn: ${(fy(TREE, ['stop', a]).out + '').replace(/\s+/g, ' ').slice(0, 100)}`);
  await watch('after Stop', a, 14, 0);
  out(`  resume: ${(fy(TREE, ['resume', a]).out + '').replace(/\s+/g, ' ').slice(0, 100)}`);
  await watch('after resume', a, 50, replies(a));
  // b) Restart CLI mid-turn
  const b = await startCodex('R5-restart', 'SLOW25 hi');
  await sleep(6000);
  out(`  Restart CLI mid-turn: ${(fy(TREE, ['restart', b]).out + '').replace(/\s+/g, ' ').slice(0, 120)}`);
  await watch('after Restart CLI', b, 50, 0);
  // c) daemon restart mid-turn
  const c = await startCodex('R5-daemon', 'SLOW25 hi');
  await sleep(6000);
  proxyOff();
  await stopDaemon('SIGTERM');
  const u5b = await startDaemon('rp5b', TREE);
  proxyOn();
  out(`  daemon restarted mid-turn (ready=${u5b.ready})`);
  await watch('after the daemon restart', c, 50, 0);
  proxyOff();
}

// ================= xg: does the hooks answer last? ferrets started with growing gaps after the first
if (ROWS.includes('xg')) {
  out('\n=== ROW XG: Codex ferrets started with growing gaps (the trust answer: does it stay yes?)');
  await stopDaemon('SIGTERM');
  const ug = await startDaemon('rpxg', TREE);
  proxyOn();
  await sleep(14_000);
  out(`  daemon ready=${ug.ready}; first ferret at 14 s after ready, then the gaps ${process.env.UT_GAPS ?? '20,45,70,100,150'} s`);
  const gaps = [0, ...(process.env.UT_GAPS ?? '20,45,70,100,150').split(',').map(Number)];
  let sinceReady = 14;
  for (const [k, gap] of gaps.entries()) {
    await sleep(gap * 1000);
    sinceReady += gap;
    const id = await startCodex(`G${k}`, 'hi');
    for (let i = 0; i < 40 && !transcript(id).includes('SYNTHETIC-REPLY'); i++) await sleep(1000);
    await sleep(6000);
    sinceReady += 6;
    const pn = paneOf(id);
    out(`  ferret ${k} (gap ${gap} s, about ${sinceReady} s after the daemon was ready): ${argvInfo(id)}; question in pane: ${pn === undefined ? '?' : QUESTION.test(shot(pn))}; reports [${(await arrived(id)).note}]`);
  }
  proxyOff();
}

// ================= xc1 (H head): Codex, ONE /clear typed in the pane, then five messages; each once at the model and once in the chat; then Restart CLI and one more
if (ROWS.includes('xc1')) {
  out('\n=== ROW XC1: Codex /clear, then five messages, Restart CLI, one more (messages sent with fy send = the daemon route the page uses)');
  proxyOn();
  await sleep(10_000);
  const id = await startCodex('XC1', 'hi MK-XC1m0');
  await sleep(25_000);
  const rollouts = (): { short: string; text: string }[] => Bun.spawnSync(['find', process.env.UT_ROOT ?? HOME, '-maxdepth', '12', '-name', 'rollout-*.jsonl'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '').map(path => ({ short: (path.split('/').pop() ?? '').slice(-14, -6), text: readFileSync(path, 'utf8') }));
  const where = (mk: string): string => rollouts().filter(r => r.text.includes(mk)).map(r => r.short + 'x' + (r.text.split(mk).length - 1)).join(', ') || 'no rollout file';
  const oneMsg = async (n: number, label: string): Promise<void> => {
    const mk = 'MK-XC1m' + n; const asked = nModel; const tr0 = (transcript(id).split(mk).length - 1);
    out('  ' + (fy(TREE, ['send', id, mk + ' say it']).code === 0 ? 'fy send ok' : 'fy send FAILED'));
    await sleep(22_000);
    const q = fy(TREE, ['queue', id]); const qLine = (q.out + q.err).split('\n').filter(l => l.includes(mk)).join(' | ').replace(/\s+/g, ' ').slice(0, 200);
    out('  [' + label + ' msg ' + n + ' ' + mk + '] model requests since sent: ' + (nModel - asked) + ' (a healthy message = the control value); in the chat (transcript) x' + ((transcript(id).split(mk).length - 1) - tr0) + '; in the rollout files: ' + where(mk) + '; ticks/queue: ' + qLine);
  };
  await oneMsg(1, 'control BEFORE /clear');
  const pane = panes()[0];
  out('  pane found: ' + (pane === undefined ? 'NONE' : pane.target));
  if (pane !== undefined) { Bun.spawnSync(['tmux', '-S', pane.sock, 'send-keys', '-t', pane.target, '-l', '/clear']); await sleep(300); Bun.spawnSync(['tmux', '-S', pane.sock, 'send-keys', '-t', pane.target, 'Enter']); }
  await sleep(14_000);
  out('  after /clear the pane says: ' + (pane === undefined ? '-' : shot(pane).split('\n').filter(l => l.trim() !== '').slice(-4).join(' / ').slice(0, 260)));
  for (let n = 2; n <= 6; n++) await oneMsg(n, 'after /clear');
  const rs = fy(TREE, ['restart', id]); out('  Restart CLI -> ' + rs.code + ' ' + (rs.out + rs.err).replace(/\s+/g, ' ').slice(0, 120)); await sleep(25_000);
  await oneMsg(7, 'after Restart CLI');
  out('  chat (transcript) now: ' + transcript(id).length + ' bytes; markers: ' + [1, 2, 3, 4, 5, 6, 7].map(n => 'm' + n + 'x' + (transcript(id).split('MK-XC1m' + n).length - 1)).join(' '));
}
out('\nRP DONE');
model.stop(true);
proxyOff();
await stopDaemon('SIGTERM').catch(() => undefined);
process.exit(0);
