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
  const r = run([process.execPath, join(HERE, 'device2.ts'), ...args, ...(args.length < 2 ? [TREE] : [])], { cwd: join(process.env.UT_TREES ?? '/home/kirin/updtest', `wt-${TREE}`), env: { ...envFor(), PATH: `${BIN}:/usr/bin:/bin:${process.execPath.replace(/\/bun$/, '')}`, UT_ROOT: U, UT_PORT: process.env.UT_PORT ?? '7457', ...(process.env.UT_APP_ORIGIN === undefined ? {} : { UT_APP_ORIGIN: process.env.UT_APP_ORIGIN }), UT_TREES: process.env.UT_TREES ?? '/home/kirin/updtest' }, timeoutMs: 120_000 });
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

const leadId = '';
void leadId;
// ================= ROW 3 on ANOTHER PORT: the build alone on port ${UT_PORT}; a ferret's pane runs `fy` without FY_HOME / FY_URL / FY_PORT
out(`\n############ ROW 3 (other port): ${VARIANT.toUpperCase()} build on port ${process.env.UT_PORT}; no FY_PREVIEW_INSTANCE`);
useBuild(cbVar);
const up = await startDaemon('f5-port', TREE);
if (!up.ready) { out('DAEMON DID NOT START'); process.exit(2); }
const F = FYV(cbVar);
F(['secret', 'set', 'DEEPSEEK_API_KEY'], `sk-made-up-${crypto.randomUUID()}`);
F(['login', 'add', 'deepseek', '--id', 'l-deepseek', '--yes', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`]);
let busy = '';
for (let i = 0; i < 3 && busy === ''; i++) { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: 'l-deepseek', mode: 'auto', name: 'busy', prompt: 'F5-BUSY work' }); if (r.status < 300) busy = String(r.json?.id ?? ''); else await sleep(8000); }
out(`busy ferret ${busy}; the daemon is on port ${process.env.UT_PORT}; the pane has no FY_HOME/FY_URL/FY_PORT (PR 4489 not in this base)`);
for (let i = 0; i < 120 && busyRounds < NR; i++) await sleep(3000);
for (let i = 0; i < 10 && busyResults.filter(r => /PROBE-/.test(r)).length < 2; i++) await sleep(3000);
busyResults.filter(r => /PROBE-/.test(r)).forEach((r, i) => out(`  [probe ${i + 1}] ${r.slice(0, 900)}`));
server.stop(true);
await stopDaemon('SIGTERM').catch(() => undefined);
process.exit(0);
