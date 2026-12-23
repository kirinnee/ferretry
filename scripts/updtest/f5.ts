/**
 * f5.ts — THE fy5 -> fy REHEARSAL (task F13783, order of dominik 2026-12-23). A home made and used by the TEST build (the owner's 5.0 preview: no passkey, port 7457,
 * FY_PREVIEW_INSTANCE=1), opened by a VARIANT build (UT_VARIANT=rc: the preview's own address, a real build; or normal: the production address), and back.
 * Needs UT_CB_TEST and UT_CB_VAR (folders with compiled fy and fyd), UT_PORT=7457. Real Claude Code (UT_CC_BIN) at a made-up /v1/messages server, no login of a person.
 * Printed: what the person-level surfaces say at each step (the daemon's own words), never a secret value.
 */
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, PROJ, U, call, fy, prepWorld, run, say, sleep, startDaemon, stopDaemon, envFor } from './lib.ts';

const TREE = process.argv[2] ?? 'fin-base';
const VARIANT = process.env.UT_VARIANT ?? 'normal';
const cbTest = process.env.UT_CB_TEST as string;
const cbVar = process.env.UT_CB_VAR as string;
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const HERE = new URL('.', import.meta.url).pathname;
const WAIT_MIN = Number(process.env.UT_WINDOW_MIN ?? '10.6');
const out = (line = ''): void => console.log(line);
const show = (r: { code: number; out: string; err: string }): string => (r.out + ' ' + r.err).replace(/\s+/g, ' ').slice(0, 600);
const FYV = (cb: string) => (args: string[], input?: string) => { process.env.UT_CBIN = cb; return fy(TREE, args, input); };
const useBuild = (cb: string): void => { process.env.UT_CBIN = cb; rmSync(join(BIN, 'fy'), { force: true }); symlinkSync(join(cb, 'fy'), join(BIN, 'fy')); };
const device = (args: string[]): string => {
  const r = run([process.execPath, join(HERE, 'device2.ts'), ...args, ...(args.length < 2 ? [TREE] : [])], { cwd: join(process.env.UT_TREES ?? '/home/kirin/updtest', `wt-${TREE}`), env: { ...envFor(), PATH: `${BIN}:/usr/bin:/bin:${process.execPath.replace(/\/bun$/, '')}`, UT_ROOT: U, UT_PORT: process.env.UT_PORT ?? '7457', ...(process.env.UT_FORM ? { UT_FORM: process.env.UT_FORM } : {}), ...(process.env.UT_APP_ORIGIN === undefined ? {} : { UT_APP_ORIGIN: process.env.UT_APP_ORIGIN }), UT_TREES: process.env.UT_TREES ?? '/home/kirin/updtest' }, timeoutMs: 120_000 });
  return (r.out + r.err).split('\n').filter(l => l.trim() !== '' && !/^direnv|agent-env/.test(l)).map(l => '    ' + l.slice(0, 700)).join('\n');
};

// ---- the made-up model server
let busyHanded = 0; let busyRounds = 0; let busyDone = 0; let busyOutputs = 0;
const NR = Number(process.env.UT_ROUNDS ?? '60');
const busyResults: string[] = [];
const flat = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (b?.type === 'text' ? String(b.text) : b?.type === 'tool_result' ? flat(b.content) : '')).join('\n') : '');
const models = new Set<string>();
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text); } catch { return {}; } })() as { stream?: boolean; model?: string; messages?: { role?: string; content?: unknown }[]; tools?: unknown[] };
    const msgs = body.messages ?? [];
    const tools = body.tools?.length ?? 0;
    if (body.model) models.add(body.model);
    const message = { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json({ ...message, content: [{ type: 'text', text: 'OK-F5' }], stop_reason: 'end_turn' });
    const lastUser = [...msgs].reverse().find(m => m.role === 'user');
    const lastText = JSON.stringify(lastUser ?? '');
    const toolResult = lastText.includes('tool_result');
    const first = JSON.stringify(msgs[0] ?? '');
    const pathM = first.match(/\/[A-Za-z0-9_.\/-]*\/turns\/turn-\d+\.md/);
    let fileText = '';
    if (pathM !== null && tools > 0) { try { fileText = readFileSync(pathM[0], 'utf8'); } catch { fileText = ''; } }
    const isBusy = fileText.includes('F5-BUSY');
    let command = '';
    if (isBusy && tools > 0) {
      if (toolResult) busyResults.push(flat((lastUser as { content?: unknown }).content).replace(/\s+/g, ' ').slice(0, 900));
      if (!toolResult && busyHanded === 0) { busyHanded = Date.now(); busyRounds = 1; command = 'sleep 4'; }
      else if (toolResult && busyRounds >= 1 && busyRounds < NR) {
        busyRounds++;
        if (busyRounds === 2 || busyRounds === Number(process.env.UT_PROBE_ROUND ?? '50')) { busyOutputs++; command = `echo "PROBE-${busyRounds} at $(date +%T)"; echo "pane env names: $(env | sed 's/=.*//' | grep -E '^FY_' | tr '\\n' ' ')"; echo "FY_HOME=\${FY_HOME:-unset} FY_URL=\${FY_URL:-unset} FY_PORT=\${FY_PORT:-unset}"; echo "fy is: $(command -v fy)"; fy daemon status 2>&1 | head -4; echo "exit=$?"; fy ferrets 2>&1 | head -3; echo done`; }
        else command = 'sleep 4';
      } else if (toolResult && busyRounds >= NR && busyDone === 0) busyDone = Date.now();
    }
    const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }]];
    if (command !== '') ev.push(['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${busyRounds}_${Date.now()}`, name: 'Bash', input: {} } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'busy work', timeout: 120000 }) } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } }]);
    else ev.push(['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK-F5' } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }]);
    ev.push(['message_stop', { type: 'message_stop' }]);
    return new Response(ev.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  },
});
say(`made-up /v1/messages server on 127.0.0.1:${server.port}`);
prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
writeFileSync(join(BIN, 'claude'), `#!/bin/sh\nexec ${ccBin} "$@"\n`);
chmodSync(join(BIN, 'claude'), 0o755);

// ---- a snapshot of what a person would care about (never a secret value)
const snap = async (fyv: (a: string[], i?: string) => ReturnType<typeof fy>): Promise<Record<string, string>> => {
  const s: Record<string, string> = {};
  const fl = await call('GET', '/v1/ferrets');
  const fj = fl.json as unknown; const list = (Array.isArray(fj) ? fj : ((fj as { ferrets?: unknown[] } | undefined)?.ferrets ?? [])) as { id: string; state?: string; name?: string }[];
  s['ferrets'] = `${list.length}: ${list.map(f => `${f.name ?? f.id.slice(-6)}=${f.state ?? '?'}`).sort().join(' ')}`;
  for (const f of list) {
    const tr = fyv(["transcript", f.id, "--json", "--limit", "500"]).out;
    s[`chat:${f.name ?? f.id.slice(-6)}`] = `transcript has first prompt: ${/hi-[12] hello|hi-after|F5-BUSY/.test(tr)}; second message: ${tr.includes("second message to")}; replies OK-F5: ${(tr.match(/OK-F5/g) ?? []).length}`;
  }
  const sec = fyv(['secret', 'ls']); s['secrets'] = show(sec).replace(/\s+/g, ' ').slice(0, 160);
  const les = fyv(['lesson', 'global']); s['lessons'] = show(les).slice(0, 140);
  const dv = await call('GET', '/v1/pair/devices'); s['devices'] = JSON.stringify(((dv.json as { devices?: { id?: string; deviceId?: string }[] } | undefined)?.devices ?? dv.json ?? []) as unknown).replace(/"/g, '').slice(0, 200);
  s['agenda'] = show(fyv(['agenda', 'ls', '--session', leadId])).slice(0, 200);
  s['runtimes'] = show(fyv(['runtimes'])).slice(0, 200);
  s['terminals'] = show(fyv(['terminal', 'slots'])).slice(0, 160);
  s['board'] = show(fyv(['board', 'status'])).slice(0, 140);
  s['health'] = ((): string => { return 'see below'; })();
  return s;
};
const diff = (a: Record<string, string>, b: Record<string, string>): void => { for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { if (k === 'health') continue; const same = a[k] === b[k]; out(`  ${same ? 'SAME   ' : 'CHANGED'} ${k}: ${same ? (a[k] ?? '').slice(0, 150) : `${(a[k] ?? '(none)').slice(0, 140)}  ->  ${(b[k] ?? '(none)').slice(0, 140)}`}`); } };
let leadId = '';
const healthLine = async (): Promise<string> => { const h = await call('GET', '/v1/health'); const j = h.json as Record<string, unknown> | undefined; return `HTTP ${h.status} testInstance=${JSON.stringify(j?.testInstance ?? null)} tryInstance=${JSON.stringify(j?.tryInstance ?? null)} version=${JSON.stringify(j?.version ?? null)}`; };
const secFlags = async (): Promise<string> => { const r = await call('GET', '/v1/security'); return `HTTP ${r.status} ${r.text.replace(/\s+/g, ' ').slice(0, 300)}`; };

// ================= PHASE A: the TEST build makes and uses the home
out(`\n############ PHASE A: the TEST build (preview: origin ferretry-v5.pages.dev, no passkey) on port ${process.env.UT_PORT}`);
process.env.UT_PREVIEW = '1';
useBuild(cbTest);
process.env.UT_APP_ORIGIN = 'https://ferretry-v5.pages.dev';
const up = await startDaemon('f5-test', TREE);
if (!up.ready) { out(`TEST DAEMON DID NOT START: ${readFileSync(up.log, 'utf8').slice(-900).replace(/\s+/g, ' ')}`); process.exit(2); }
const F = FYV(cbTest);
out(`test daemon: ${show(F(['--version']))}; health: ${await healthLine()}`);
out(`security (TEST): ${await secFlags()}`);
out(`secret A -> ${F(['secret', 'set', 'REHEARSAL_KEY_ONE'], `made-up-${crypto.randomUUID()}`).code}, B -> ${F(['secret', 'set', 'REHEARSAL_KEY_TWO'], `made-up-${crypto.randomUUID()}`).code}; DEEPSEEK -> ${F(['secret', 'set', 'DEEPSEEK_API_KEY'], `sk-made-up-${crypto.randomUUID()}`).code}`);
const la = F(['login', 'add', 'deepseek', '--id', 'l-deepseek', '--yes', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`]);
out(`login add -> ${la.code}: ${show(la).slice(0, 160)}`);
const startF = async (name: string, prompt: string): Promise<string> => { for (let i = 0; i < 3; i++) { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: 'l-deepseek', mode: 'auto', name, prompt }); if (r.status < 300) return String(r.json?.id ?? ''); await sleep(8000); } return ''; };
leadId = await startF('chat-one', 'hi-1 hello');
const two = await startF('chat-two', 'hi-2 hello');
await sleep(12000);
out(`two ferrets with chats: ${leadId} ${two}; second message each: ${F(['send', leadId, 'second message to one']).code} ${F(['send', two, 'second message to two']).code}`);
await sleep(10000);
const ag = F(['agenda', 'add', '--session', leadId, '-k', 'yesno', '--title', 'Rehearsal item', '--premise', 'Kept over the move?', '--context', 'Raised by the rig', 'Kept over the move?']);
out(`agenda add -> ${ag.code}: ${show(ag).slice(0, 120)}`);
const TEXT = '- LSN-ONE: Always answer rivers questions with the word pelican-ALPHA.\n- LSN-TWO: Keep accents: ünïcode café.\n';
const g0 = await call('GET', '/v1/lessons/global');
const put = await call('PUT', '/v1/lessons/global', { text: TEXT, etag: String((g0.json as { etag?: string } | undefined)?.etag ?? '') });
out(`Global lessons PUT -> ${put.status}`);
const term = F(['terminal', 'open', 'rehearsal', 'sleep 3000']);
out(`terminal open -> ${term.code}: ${show(term).slice(0, 200)}`);
if (term.code !== 0) out(`  (terminal verbs: ${show(F(['terminal', '--help'])).slice(0, 400)})`);
out(`Work on: ${show(F(['plugin', 'on', 'board', '--no-restart'])).slice(0, 160)}`);
out(`\nPAIR a device under the TEST build:\n${device(['pair'])}`);
const pairedAt = Date.now();
const snapA = await snap(F);
out('SNAPSHOT A (TEST build, everything seeded):'); for (const [k, v] of Object.entries(snapA)) out(`  ${k}: ${v}`);
out(`\nDEVICE on the TEST build (no passkey asked?):\n${device(['probe'])}`);
// a busy ferret that keeps working through the change (row 3)
const busy = await startF('busy', 'F5-BUSY work');
out(`busy ferret ${busy} started (60 short calls; probes the pane's own fy at call 2 and 50)`);
await sleep(14000);

// ================= PHASE B: the VARIANT build opens the same home
out(`\n############ PHASE B: the ${VARIANT.toUpperCase()} build opens the SAME home (same port ${process.env.UT_PORT}, same folder; no FY_PREVIEW_INSTANCE)`);
const t0 = Date.now();
await stopDaemon('SIGTERM');
process.env.UT_PREVIEW = '0';
delete process.env.UT_PREVIEW;
useBuild(cbVar);
process.env.UT_APP_ORIGIN = VARIANT === 'rc' ? 'https://ferretry-v5.pages.dev' : 'https://ferretry.pages.dev';
const upB = await startDaemon('f5-var', TREE);
out(`${VARIANT} daemon ready=${upB.ready} exited=${upB.exited} in ${upB.ms} ms`);
if (!upB.ready) { out(`BOOT LOG TAIL: ${readFileSync(upB.log, 'utf8').slice(-1500).replace(/\s+/g, ' ')}`); }
else {
  const V = FYV(cbVar);
  out(`version: ${show(V(['--version']))}; health: ${await healthLine()}`);
  out(`security (${VARIANT}): ${await secFlags()}`);
  await sleep(6000);
  const snapB = await snap(V);
  out(`ROW 1: what stays (A -> B):`); diff(snapA, snapB);
  out(`\nROW 2: the device that was paired under the TEST build, opening the ${VARIANT.toUpperCase()} build — ${Math.round((Date.now() - pairedAt) / 1000)} s after pairing (inside the 10-minute first window):\n${device(['probe'])}`);
  out(`\nROW 2: acts that ask a passkey, from the same device (settings change, open a terminal):\n${device(['act'])}`);
  out(`\nROW 2: now wait until the pairing's 10-minute window has passed (${WAIT_MIN} min after pairing)`);
  const waitMs = Math.max(0, pairedAt + WAIT_MIN * 60_000 - Date.now());
  await sleep(waitMs);
  out(`\nROW 2: the SAME device, ${Math.round((Date.now() - pairedAt) / 1000)} s after pairing:\n${device(['probe'])}`);
  out(`\nROW 2: the device tries to make a passkey (window closed):\n${device(['register'])}`);
  out(`\nROW 2: the HOST's way in (no device): fy at the machine`);
  out(`  fy --help (verbs about passkey/access/pair): ${show(V(['--help'])).split(/\s+/).filter(w => /passkey|access|pair|unlock|device|security/i.test(w)).join(' ')}`);
  const pk = V(['passkey', '--help']); out(`  fy passkey --help -> ${pk.code}: ${show(pk).slice(0, 500)}`);
  const devs = await call('GET', '/v1/pair/devices'); const did = ((JSON.parse(readFileSync(join(U, 'device', 'key.json'), 'utf8')) as { deviceId: string }).deviceId);
  out(`  host reads the passkey status of the device: GET /v1/passkeys -> ${(await call('GET', '/v1/passkeys')).text.replace(/\s+/g, ' ').slice(0, 300)}`);
  const w = V(['passkey', 'window', did]); out(`  fy passkey window <device> -> ${w.code}: ${show(w).slice(0, 400)}`);
  if (w.code !== 0) { const w2 = await call('POST', '/v1/passkeys/registration-window', { deviceId: did }); out(`  (route POST /v1/passkeys/registration-window -> ${w2.status} ${w2.text.replace(/\s+/g, ' ').slice(0, 300)})`); }
  out(`  host mints a pairing code (fy pair at the machine): ${show(V(['pair'])).replace(/[A-Z0-9]{4,}-[A-Z0-9]{4,}/g, '<code>').slice(0, 300)}`);
  out(`\nROW 2: the device MAKES a passkey (window reopened by the owner at the machine):\n${device(['register'])}`);
  out(`\nROW 2: the device UNLOCKS with it:\n${device(['unlock'])}`);
  const OTHER = VARIANT === 'rc' ? 'https://ferretry.pages.dev' : 'https://ferretry-v5.pages.dev';
  out(`\nROW 5: the same passkey, but the page says it is at the OTHER address (${OTHER}):\n${device(['unlock', TREE, OTHER])}`);
  out(`\nROW 5: a new passkey made at the OTHER address (${OTHER}) — asked of the machine:\n${device(['register', TREE, OTHER])}`);
  out(`\nROW 3: the busy ferret kept working through the change? model-server saw ${busyRounds} rounds of ${NR}; handed at +${busyHanded === 0 ? 'never' : Math.round((busyHanded - t0) / 1000)} s from the swap start`);
  for (let i = 0; i < 100 && busyRounds < Number(process.env.UT_PROBE_ROUND ?? '50') + 2; i++) await sleep(3000);
  out(`ROW 3: pane probe outputs the model got (first = before/at the swap, second = later; BIN/fy is the ${VARIANT} build now):`);
  busyResults.filter(r => /PROBE-/.test(r)).forEach((r, i) => out(`  [probe ${i + 1}] ${r.slice(0, 800)}`));
  out(`\nROW 3: the pane without FY_HOME and FY_URL: results above. Other port: start a second pane's view by a daemon on another port is NOT done here (see report).`);
}

// ================= PHASE C: the way back
out(`\n############ PHASE C: THE WAY BACK: ${VARIANT} -> TEST on the same home`);
await stopDaemon('SIGTERM');
process.env.UT_PREVIEW = '1';
useBuild(cbTest);
process.env.UT_APP_ORIGIN = 'https://ferretry-v5.pages.dev';
const upC = await startDaemon('f5-back', TREE);
out(`TEST daemon again: ready=${upC.ready} exited=${upC.exited} in ${upC.ms} ms`);
if (!upC.ready) out(`BOOT LOG TAIL: ${readFileSync(upC.log, 'utf8').slice(-1500).replace(/\s+/g, ' ')}`);
else {
  const F2 = FYV(cbTest);
  await sleep(6000);
  out(`health: ${await healthLine()}`);
  const snapC = await snap(F2);
  out('ROW 4: A -> C (TEST again):'); diff(snapA, snapC);
  out(`\nROW 4: the device on the TEST build again:\n${device(['probe'])}`);
  out(`\nROW 4: a new ferret starts:`); const nf = await startF('after-back', 'hi-after'); await sleep(8000); out(`  started ${nf}; state ${JSON.stringify(((await call('GET', `/v1/ferrets/${nf}`)).json as { state?: string } | undefined)?.state ?? null)}`);
}
server.stop(true);
await stopDaemon('SIGTERM').catch(() => undefined);
process.exit(0);
