/**
 * rp-cc.ts — the CLAUDE CODE half of the reports proof (dominik's order of 2026-12-23, rows 10, 3, 2, 11; task F13960 for emogene's F13783).
 * The real Claude Code program (UT_CC_BIN) at a made-up /v1/messages server, through the compiled daemon in UT_CBIN, with the look-through proxy (rp-proxy.ts)
 * on the daemon socket so every hook report is counted (kind + answer status, one-way credential hash). Nothing here is a real login: a key this script invents.
 * UT_ROWS = comma list of r10,r3,r2,r11. Prints plain lines; never a credential value.
 *
 * The made-up model reads the typed prompt (through its turns/turn-NNN.md file) and answers by keyword:
 *   NEST      a Bash call `claude -p "say hi"` (the nested program), then 8 x `sleep 4`, then a text reply
 *   PERM tag  a Bash call `echo ran >> $UT_ROOT/marker-tag` (a mode that asks makes the program ask a person first)
 *   SLOW n    n x `sleep 4`, then a text reply
 *   anything else: a text reply `REPLY(MK-xxx)` naming the marker MK-xxx of the prompt.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startProxy, tokHash } from './rp-proxy.ts';
import { BIN, HOME, PROJ, U, USER_HOME, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const TREE = process.env.UT_TREE_KEY ?? 'f5-base';
const ROWS = (process.env.UT_ROWS ?? 'r10').split(',');
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const out = (line = ''): void => console.log(line);
const KEY = `made-up-key-${crypto.randomUUID()}`;
const NSLEEP = Number(process.env.UT_NSLEEP ?? '8');

// ---------------- the made-up model server
type Req = { ctx?: string; model?: string; rules?: string; tools?: number; tool?: string; at: number; nested: boolean; k: number; kind: string; n: number; first: string; prompt: string; stream: boolean };
const reqs: Req[] = [];
const flatText = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (b?.type === 'text' ? String(b.text) : '')).join('\n') : '');
const hasToolResult = (c: unknown): boolean => Array.isArray(c) && c.some(b => b?.type === 'tool_result');
const sse = (events: [string, unknown][]): Response => new Response(events.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text); } catch { return {}; } })() as { stream?: boolean; model?: string; messages?: { role?: string; content?: unknown }[]; tools?: unknown[] };
    const msgs = body.messages ?? [];
    const stream = body.stream === true;
    const message = { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    const firstUser = msgs.find(m => m.role === 'user');
    const firstText = flatText(firstUser?.content);
    let lastPrompt = -1;
    msgs.forEach((m, i) => { if (m.role === 'user' && !hasToolResult(m.content) && flatText(m.content).trim() !== '') lastPrompt = i; });
    let k = 0;
    msgs.forEach((m, i) => { if (i > lastPrompt && m.role === 'user' && hasToolResult(m.content)) k++; });
    let prompt = lastPrompt >= 0 ? flatText(msgs[lastPrompt]?.content) : '';
    const fileM = /(\/\S*turns\/turn-\d+\.md)/.exec(prompt);
    if (fileM !== null) { try { prompt += ' ' + readFileSync(fileM[1] as string, 'utf8'); } catch { /* none */ } }
    const lastMsgText = flatText(msgs[msgs.length - 1]?.content);
    const nested = firstText.includes('say hi') && !/turns\/turn-\d+\.md/.test(firstText) && (body.tools?.length ?? 0) >= 0 && !/MK-|NEST|PERM|SLOW/.test(firstText);
    const compaction = /detailed summary of the conversation|create a detailed summary/i.test(lastMsgText) && !nested;
    let kind = 'plain'; let command = ''; let reply = `REPLY(${/MK-\w+/.exec(prompt)?.[0] ?? 'none'})`;
    if (!stream) { reqs.push({ at: Date.now(), nested, k, kind: 'side', n: msgs.length, first: firstText.slice(0, 30), prompt: '', stream }); return Response.json({ ...message, content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' }); }
    if (nested) { kind = 'nested'; reply = 'NESTED-HI'; }
    else if (compaction) { kind = 'compact'; reply = '<analysis>none</analysis><summary>SYNTHETIC-SUMMARY</summary>'; }
    else if (/NEST/.test(prompt)) { kind = 'NEST'; if (k === 0) command = 'echo "NEST-BEFORE $(date +%T) claude=$(command -v claude)"; claude -p "say hi" < /dev/null 2>&1 | head -5; echo "NEST-AFTER $(date +%T)"'; else if (k <= NSLEEP) command = 'sleep 4'; }
    else if (/RUNCMD<<[\s\S]*?>>/.test(prompt)) { kind = 'RUN'; if (k === 0) command = /RUNCMD<<([\s\S]*?)>>/.exec(prompt)?.[1] ?? 'true'; }
    else if (/LONGA/.test(prompt)) { kind = 'LONGA'; reply = `REPLY(${/MK-\w+/.exec(prompt)?.[0] ?? 'none'}) ` + 'The sky looks blue in daytime because air scatters short blue light much more than long red light, so blue comes at your eyes from every direction while the sun itself looks yellow-white; at sunset the light crosses more air and the blue is scattered away. '.slice(0, 300); }
    else if (/DLY(\d)/.test(prompt)) { kind = 'DLY'; reply = `REPLY(${/MK-\w+/.exec(prompt)?.[0] ?? 'none'}) short`; }
    else if (/PERMD/.test(prompt)) { kind = 'PERMD'; if (k === 0) command = 'echo made-up-text >> notes.txt'; }
    else if (/PERMT/.test(prompt)) { kind = 'PERMT'; if (k === 0) command = 'echo first-made-up-line >> notes.txt\necho second-made-up-line that is long enough to run past the right edge of a narrow screen for sure >> notes.txt'; }
    else if (/PERML/.test(prompt)) { kind = 'PERML'; if (k === 0) command = 'echo aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa >> notes.txt'; }
    else if (/PERME/.test(prompt)) { kind = 'PERME'; if (k === 0) command = 'echo one >> notes.txt\n\necho two >> notes.txt'; }
    else if (/PERMS/.test(prompt)) { kind = 'PERMS'; if (k === 0) command = 'echo made-up-text >> notes.txt'; }
    else if (/PERMM/.test(prompt)) { kind = 'PERMM'; if (k === 0) command = 'echo first-made-up-line >> notes.txt\necho second-made-up-line that is long enough to run past the right edge of a narrow screen for sure >> notes.txt\necho third >> notes.txt'; }
    else if (/PERM (\w+)/.test(prompt)) { kind = 'PERM'; if (k === 0) command = `echo ran >> ${process.env.UT_ROOT}/marker-${/PERM (\w+)/.exec(prompt)?.[1]}`; }
    else if (/SHELLCHK/.test(prompt)) { kind = 'SHELLCHK'; if (k === 0) command = 'echo "PATHFULL=$PATH" >> ' + process.env.UT_ROOT + '/marker-shell; echo "SHELLCHK program=$(command -v hello || echo MISSING) fy=$(command -v fy || echo MISSING) PATH-FULL=$PATH" >> ' + process.env.UT_ROOT + '/marker-shell; timeout 30 fy signal done "shell check ok" >> ' + process.env.UT_ROOT + '/marker-shell 2>&1; echo "SIGNAL-EXIT=$?" >> ' + process.env.UT_ROOT + '/marker-shell'; }
    else if (/SLOW(\d+)/.test(prompt)) { kind = 'SLOW'; if (k < Number(/SLOW(\d+)/.exec(prompt)?.[1])) command = 'sleep 4'; }
    if (stream && (body.tools?.length ?? 0) > 0 && !nested) { bodies.push({ at: Date.now(), prompt, text }); if (bodies.length > 120) bodies.shift(); }
    reqs.push({ model: String(body.model ?? ''), at: Date.now(), nested, k, kind, n: msgs.length, first: firstText.slice(0, 30), prompt: prompt.slice(-60), ctx: [...new Set(JSON.stringify(msgs).match(/MK-[A-Za-z0-9]+/g) ?? [])].join(','), stream, rules: ['first words', 'SECOND words', 'CODEXONLY-RULE'].map(w => w + ' x' + (text.split(w).length - 1)).join(', '), tools: body.tools?.length ?? 0, tool: k >= 1 ? JSON.stringify(msgs[msgs.length - 1]?.content ?? '').slice(0, 400) : '' });
    const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }]];
    if (command !== '') ev.push(['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${Date.now()}_${k}`, name: 'Bash', input: {} } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: kind === 'PERMD' ? 'List the demo folder' : 'rig work', timeout: 120000 }) } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } }]);
    else ev.push(['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }]);
    ev.push(['message_stop', { type: 'message_stop' }]);
    if (kind === 'LONGA') await Bun.sleep(8000);
    if (kind === 'DLY') await Bun.sleep(Number(/DLY(\d)/.exec(prompt)?.[1] ?? '1') * 1000);
    return sse(ev);
  },
});
say(`made-up /v1/messages server on 127.0.0.1:${server.port}; real program ${ccBin}`);

prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
symlinkSync(ccBin, join(BIN, 'claude'));
chmodSync(join(BIN, 'claude'), 0o755);
if (process.env.UT_CBIN !== undefined) { rmSync(join(BIN, 'fy'), { force: true }); symlinkSync(join(process.env.UT_CBIN, 'fy'), join(BIN, 'fy')); }
say('fy beside the daemon: ' + join(BIN, 'fy') + ' -> ' + (existsSync(join(BIN, 'fy')) ? readlinkSync(join(BIN, 'fy')) : 'MISSING'));
const bash = Bun.which('bash');
if (bash !== null && !existsSync(join(BIN, 'sh'))) symlinkSync(bash, join(BIN, 'sh'));
const ver = Bun.spawnSync([join(BIN, 'claude'), '--version'], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString().trim();

const cbin = process.env.UT_CBIN as string;
out(`##### RP-CC build ${cbin.split('/').pop()} rows ${ROWS.join(',')}; Claude Code ${ver}; made-up model; no login of a person`);
const up = await startDaemon('rpcc', TREE);
if (!up.ready) { out('DAEMON DID NOT START'); process.exit(2); }
const secret = fy(TREE, ['secret', 'set', 'CC_MADE_UP_KEY'], KEY);
fy(TREE, ['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']);
const mkLogin = (id: string): string => { const r = fy(TREE, ['login', 'add', 'claude-code', '--id', id, '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:CC_MADE_UP_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`]); return `login ${id} -> ${r.code}`; };
out(`setup: secret ${secret.code}; ${mkLogin('cc-env')}; ${mkLogin('cc-env2')}`);
await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
out(`runtimes: ${fy(TREE, ['runtime', 'ls']).out.replace(/\s+/g, ' ').slice(0, 300)}`);

// ---------------- helpers
const hhmmss = (): string => new Date().toISOString().slice(11, 19);
const sockPanes = (): { sock: string; target: string; pid: string }[] => {
  const socks = Bun.spawnSync(['find', HOME, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd*.sock'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
  const res: { sock: string; target: string; pid: string }[] = [];
  for (const sock of socks) for (const line of Bun.spawnSync(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{session_name}:#{window_index}.#{pane_index} #{pane_pid}'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '')) { const [target, pid] = line.split(' '); res.push({ sock, target: target ?? '', pid: pid ?? '' }); }
  return res;
};
const paneOf = (id: string): { sock: string; target: string } | undefined => {
  for (const p of sockPanes()) { try { if (readFileSync(`/proc/${p.pid}/environ`, 'utf8').split('\0').includes(`FY_SESSION_ID=${id}`)) return { sock: p.sock, target: p.target }; } catch { /* gone */ } }
  return undefined;
};
const shot = (p: { sock: string; target: string } | undefined): string => (p === undefined ? '' : Bun.spawnSync(['tmux', '-S', p.sock, 'capture-pane', '-p', '-t', p.target], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().replace(/\n+$/u, ''));
const typePane = async (id: string, text: string): Promise<boolean> => {
  const p = paneOf(id); if (p === undefined) return false;
  Bun.spawnSync(['tmux', '-S', p.sock, 'send-keys', '-t', p.target, '-l', text]); await sleep(400);
  Bun.spawnSync(['tmux', '-S', p.sock, 'send-keys', '-t', p.target, 'Enter']); return true;
};
const keyPane = (id: string, key: string): void => { const p = paneOf(id); if (p !== undefined) Bun.spawnSync(['tmux', '-S', p.sock, 'send-keys', '-t', p.target, key]); };
const envOfFerret = (id: string): Record<string, string> | undefined => {
  for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) {
    try { const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0'); if (env.includes(`FY_SESSION_ID=${id}`) && env.some(e => e.startsWith('FY_SESSION_TOKEN='))) return Object.fromEntries(env.filter(e => e.includes('=')).map(e => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)])); } catch { /* gone */ }
  }
  return undefined;
};
/** the program's own command line of a ferret: only the flags that name a conversation */
const claudeArgs = (id: string): string => {
  const found: string[] = [];
  for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) {
    try {
      const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0'); if (!env.includes(`FY_SESSION_ID=${id}`)) continue;
      const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(a => a !== '');
      if (!args.some(a => /claude|node/.test(a))) continue;
      const i = args.findIndex(a => /^--(resume|session-id|continue|fork-session)$/.test(a));
      if (i >= 0) found.push(`pid ${pid} ${args[i]} ${args[i + 1]?.startsWith('--') ? '' : (args[i + 1] ?? '').slice(0, 8)}`);
    } catch { /* gone */ }
  }
  return found.length === 0 ? '(no --resume/--session-id flag seen)' : [...new Set(found)].join('; ');
};
const bodies: { at: number; prompt: string; text: string }[] = [];
const PHR = ['Ferretry tools: you drive terminals', 'Ferretry settings: this machine', 'Sub-ferret: you were started by a lead ferret'];
const phr = (label: string, mk: string): void => { const bs = bodies.filter(x => x.prompt.includes(mk)); const b = bs[bs.length - 1]; out('  [' + label + '] lost rules in the request (' + bs.length + ' main request(s) named ' + mk + '; last one): ' + (b === undefined ? 'NOT LOOKED AT' : PHR.map(p => p.slice(0, 22) + '=' + countIn(b.text, p)).join(' | '))); };
let proxy: ReturnType<typeof startProxy> | undefined;
const proxyOn = (): void => { proxy = startProxy(HOME); };
const proxyOff = (): void => { proxy?.stop(); proxy = undefined; };
const tokCache = new Map<string, string>();
const mine = (id: string): { kind: string; status: number | undefined; at: number }[] => { const live = envOfFerret(id)?.FY_SESSION_TOKEN; if (live !== undefined) tokCache.set(id, live); const t = live ?? tokCache.get(id); return t === undefined ? [] : (proxy?.seen ?? []).filter(s => s.tok === tokHash(t)).map(s => ({ kind: s.kind, status: s.status, at: s.at })); };
const kinds = (id: string): string => { const m = mine(id); const c: Record<string, number> = {}; for (const r of m) { const key = `${r.kind}:${r.status ?? 'none'}`; c[key] = (c[key] ?? 0) + 1; } return `${m.length} report(s) ${JSON.stringify(c)}`; };
const startCC = async (name: string, prompt: string, runtime = 'cc-env'): Promise<string> => {
  for (let i = 0; i < 4; i++) { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: process.env.UT_MODE ?? 'auto', runtime, name, prompt }); if (r.status < 300) return String(r.json?.id ?? ''); await sleep(6000); }
  return '';
};
const record = async (id: string): Promise<{ state: string; fields: string }> => {
  const r = await call('GET', `/v1/ferrets/${id}`); const j = (r.json ?? {}) as Record<string, unknown>;
  const flat: string[] = [];
  const walk = (o: unknown, path: string, depth: number): void => { if (o === null || typeof o !== 'object' || depth > 2) return; for (const [key, v] of Object.entries(o as Record<string, unknown>)) { const p = path === '' ? key : `${path}.${key}`; if (typeof v === 'object' && v !== null) walk(v, p, depth + 1); else if (/conv|state|status|wait|resume|session|turn|busy|ask|permission|harness|runtime/i.test(p) && !/token|secret|key$/i.test(p)) flat.push(`${p}=${String(v).slice(0, 36)}`); } };
  walk(j, '', 0);
  return { state: String(j.state ?? `HTTP ${r.status}`), fields: flat.join(' ') };
};
const viewOf = async (id: string): Promise<string> => { const r = await call('GET', '/v1/ferrets'); const arr = (Array.isArray(r.json) ? r.json : (r.json?.ferrets ?? r.json?.sessions ?? [])) as Record<string, unknown>[]; const v = arr.find(x => x.id === id); if (v === undefined) return `view: not in the list (HTTP ${r.status}, ${arr.length} rows)`; const sj = (() => { try { const d = JSON.parse(readFileSync(join(HOME, 'state/ferrets', id, 'state.json'), 'utf8')) as Record<string, unknown>; const pr = d.permissionRequest as { tool?: string; question?: string; selected?: number } | undefined; return `turnState=${String(d.turnState ?? '-')} status=${String(d.status ?? '-')} permissionRequest=${pr === undefined ? 'none' : `${pr.tool}:${pr.question}:selected ${pr.selected}`}`; } catch { return 'no state.json'; } })();
  return `state.json[${sj}]`; };
const jsonls = (): { path: string; short: string; lines: number; text: string }[] => {
  const files = Bun.spawnSync(['find', U, '-maxdepth', '12', '-name', '*.jsonl', '-path', '*projects*'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
  return files.map(path => { const text = readFileSync(path, 'utf8'); return { path, short: (path.split('/').pop() ?? '').slice(0, 8), lines: text.split('\n').filter(l => l !== '').length, text, m: statSync(path).mtimeMs }; }).sort((a, b) => a.m - b.m).map(({ path, short, lines, text }) => ({ path, short, lines, text }));
};
const jsonlLine = (): string => jsonls().map(j => `${j.short}(${j.lines} lines)`).join(' ') || '(none)';
const whereMarker = (mk: string): string => { const hits = jsonls().filter(j => j.text.includes(mk)).map(j => `${j.short}x${j.text.split(mk).length - 1}`); return hits.length === 0 ? 'in no conversation file' : hits.join(', '); };
const transcriptOf = (id: string): string => fy(TREE, ['transcript', id, '--json', '--limit', '300']).out;
const countIn = (s: string, needle: string): number => s.split(needle).length - 1;
const waitReply = async (id: string, mk: string, max = 60): Promise<boolean> => { for (let i = 0; i < max; i++) { if (transcriptOf(id).includes(`REPLY(${mk})`)) return true; await sleep(1000); } return false; };
const marks = (id: string, list: string[]): string => { const t = transcriptOf(id); return list.map(m => `${m}: reply x${countIn(t, `REPLY(${m})`)}`).join(', '); };
const chatMessages = (id: string): string => { try { const j = JSON.parse(transcriptOf(id)) as unknown; const arr = Array.isArray(j) ? j : ((j as { messages?: unknown[]; entries?: unknown[] }).messages ?? (j as { entries?: unknown[] }).entries ?? []); return `${arr.length} messages in fy transcript`; } catch { return 'fy transcript: not a JSON list'; } };
const snap = async (id: string, label: string, mks: string[]): Promise<void> => {
  const r = await record(id);
  out(`  [${label}] state=${r.state}; record: ${r.fields}`);
  out(`  [${label}] program flag: ${claudeArgs(id)}; conversation files: ${jsonlLine()}`);
  out(`  [${label}] app chat: ${chatMessages(id)}; ${marks(id, mks)}; where each marker went: ${mks.map(m => `${m} -> ${whereMarker(m)}`).join(' | ')}`);
  out(`  [${label}] reports so far: ${kinds(id)}`);
};
const send = (id: string, text: string): string => { const r = fy(TREE, ['send', id, text]); return `fy send -> ${r.code}`; };
const setHarness = async (perm: 'skip' | 'auto'): Promise<void> => {
  const cur = await call('GET', '/v1/config/file?path=harness-claude-code.yaml');
  const put = await call('PUT', '/v1/config/file', { path: 'harness-claude-code.yaml', text: `permissionMode: ${perm}\n`, etag: cur.json?.etag ?? '' });
  const c = await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
  out(`  harness-claude-code.yaml permissionMode ${perm}: HTTP ${put.status} (confirm ${c?.status ?? 'none'})`);
};
const setWarden = async (on: boolean): Promise<void> => {
  const cur = await call('GET', '/v1/config/file?path=warden.yaml');
  const put = await call('PUT', '/v1/config/file', { path: 'warden.yaml', text: String(cur.json?.text ?? '').replace(/^enabled:.*$/m, '') + `\nenabled: ${on}\n`, etag: cur.json?.etag ?? '' });
  const c = await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
  out(`  Warden ${on ? 'ON' : 'OFF'} (warden.yaml): HTTP ${put.status} (confirm ${c?.status ?? 'none'})`);
  await sleep(3000);
};
const settle = async (): Promise<void> => { proxyOn(); out(`  look-through ON; ${process.env.UT_FIRST_DELAY ?? '15'} s wait after the daemon was ready before the first ferret`); await sleep(Number(process.env.UT_FIRST_DELAY ?? '15') * 1000); };

// ================= row 10: a nested `claude -p` in the ferret's own shell
if (ROWS.includes('r10')) {
  out('\n=== ROW 10: a nested `claude -p "say hi"` inside the ferret\'s own turn');
  await settle();
  const id = await startCC('R10', 'NEST MK-N1');
  out(`  ferret ${id}; first words NEST MK-N1; the model hands the nested call at its first tool step, then ${NSLEEP} x sleep 4 (about ${NSLEEP * 4} s more of the outer turn)`);
  const t0 = Date.now();
  const samples: { t: number; state: string; nestedSeen: boolean; k: number }[] = [];
  const nestedAt = (): number[] => reqs.filter(r => r.nested).map(r => r.at);
  let announced = false;
  for (let i = 0; i < 75; i++) {
    const r = await record(id);
    const outer = reqs.filter(q => !q.nested && q.kind === 'NEST' && q.at >= t0);
    const lastOuter = outer[outer.length - 1];
    const nestedNow = nestedAt().filter(a => a >= t0);
    const nestedDone = nestedNow.length > 0 && (lastOuter?.k ?? 0) >= 1;
    samples.push({ t: Math.round((Date.now() - t0) / 1000), state: r.state, nestedSeen: nestedDone, k: lastOuter?.k ?? -1 });
    out(`  t+${String(Math.round((Date.now() - t0) / 1000)).padStart(3)}s state=${r.state.padEnd(10)} outer step k=${lastOuter?.k ?? '-'} nested requests so far ${nestedNow.length}; reports ${mine(id).map(m => m.kind).join(',') || '-'}; files ${jsonlLine()}`);
    if (!announced && nestedDone) { announced = true; out(`  >>> the nested program has finished (outer is at step ${lastOuter?.k}); keep watching the state`); await snap(id, 'right after nested', ['MK-N1']); }
    if (lastOuter !== undefined && lastOuter.k >= NSLEEP + 1) break;
    if (transcriptOf(id).includes('REPLY(MK-N1)')) break;
    await sleep(2000);
  }
  const during = samples.filter(s => s.nestedSeen);
  const states = [...new Set(during.map(s => s.state))];
  out(`  RESULT after the nested one ended while the outer turn still ran: ${during.length} samples, states seen ${JSON.stringify(states)}; the state before the nested one began: ${JSON.stringify([...new Set(samples.filter(s => !s.nestedSeen).map(s => s.state))])}`);
  out(`  reports (kind:status @ seconds from start): ${mine(id).map(m => `${m.kind}:${m.status ?? 'none'}@${Math.round((m.at - t0) / 1000)}`).join(', ') || 'none'}`);
  out(`  nested program output in the outer's tool result: ${/NEST-AFTER/.test(transcriptOf(id)) ? 'seen in the chat' : 'NOT seen in the chat'}; nested model requests: ${reqs.filter(r => r.nested).length}`);
  out(`  the tool result the outer turn got back from the nested call: ${reqs.find(r => r.kind === 'NEST' && r.k === 1)?.tool ?? '(none)'}`);
  await waitReply(id, 'MK-N1', 70);
  for (let i = 0; i < 9; i++) { const r = await record(id); out(`  after the reply, +${i * 2}s state=${r.state} (${r.fields.split(' ').filter(x => x.startsWith('stateAt')).join('')}); reports ${mine(id).map(m => `${m.kind}@${Math.round((m.at - t0) / 1000)}`).join(',')}`); await sleep(2000); }
  await snap(id, 'outer turn finished', ['MK-N1']);
  // stop + resume in the middle of a second long turn
  const id2 = id;
  out(`  --- second long turn, then Stop and resume`);
  out(`  ${send(id2, 'NEST MK-N2')}`);
  const t1 = Date.now();
  for (let i = 0; i < 40; i++) { const o = reqs.filter(q => !q.nested && q.kind === 'NEST' && q.at >= t1); if ((o[o.length - 1]?.k ?? 0) >= 2) break; await sleep(1000); }
  await snap(id2, 'before Stop (nested done, outer mid-turn)', ['MK-N1', 'MK-N2']);
  const stop = fy(TREE, ['stop', id2]); out(`  fy stop -> ${stop.code} ${(stop.out + stop.err).replace(/\s+/g, ' ').slice(0, 120)}`);
  await sleep(6000);
  await snap(id2, 'after Stop', ['MK-N1', 'MK-N2']);
  const res = fy(TREE, ['resume', id2]); out(`  fy resume -> ${res.code} ${(res.out + res.err).replace(/\s+/g, ' ').slice(0, 160)}`);
  await sleep(14000);
  await snap(id2, 'after resume', ['MK-N1', 'MK-N2']);
  out(`  ${send(id2, 'say MK-N3 now')}`);
  const ok3 = await waitReply(id2, 'MK-N3', 60);
  await snap(id2, 'after a prompt on the resumed ferret', ['MK-N1', 'MK-N2', 'MK-N3']);
  out(`  the prompt after resume got its reply: ${ok3}; the model saw that prompt in a conversation of ${reqs.filter(r => /MK-N3/.test(r.prompt)).map(r => `${r.n} messages (first: ${JSON.stringify(r.first)})`).join(' | ') || 'none'}`);
  proxyOff();
}

// ================= row 3: two prompts, /clear, a prompt, /compact, then Copy and continue
if (ROWS.includes('r3')) {
  out('\n=== ROW 3: two prompts, /clear, a prompt, a compaction, then Copy and continue');
  if (proxy === undefined) await settle();
  const id = await startCC('R3', 'MK-A1 first');
  const all = ['MK-A1', 'MK-A2', 'MK-A3', 'MK-A4', 'MK-A5'];
  out(`  ferret ${id}; reply to A1: ${await waitReply(id, 'MK-A1', 60)}`);
  await snap(id, 'step 1: first prompt', all);
  out(`  ${send(id, 'MK-A2 second')}; reply to A2: ${await waitReply(id, 'MK-A2', 60)}`);
  await snap(id, 'step 2: second prompt', all);
  out(`  typed /clear in the pane: ${await typePane(id, '/clear')}`); await sleep(8000);
  await snap(id, 'step 3: after /clear', all);
  out(`  ${send(id, 'MK-A3 third')}; reply to A3: ${await waitReply(id, 'MK-A3', 60)}`);
  await snap(id, 'step 4: prompt after /clear', all);
  out(`  typed /compact in the pane: ${await typePane(id, '/compact')}`); await sleep(20000);
  out(`  pane tail: ${shot(paneOf(id)).split('\n').slice(-8).join(' / ').replace(/\s+/g, ' ').slice(0, 300)}; compaction summaries the model was asked: ${reqs.filter(r => r.kind === 'compact').length}`);
  await snap(id, 'step 5: after /compact', all);
  out(`  ${send(id, 'MK-A4 fourth')}; reply to A4: ${await waitReply(id, 'MK-A4', 60)}`);
  await snap(id, 'step 6: prompt after compaction', all);
  const mv = fy(TREE, ['ferret', 'move', id, '-a', 'cc-env2', '--yes']); out(`  Copy and continue = fy ferret move ${id.slice(-6)} -a cc-env2 -> ${mv.code}: ${(mv.out + mv.err).replace(/\s+/g, ' ').slice(0, 500)}`);
  if (mv.code !== 0) { const mv2 = fy(TREE, ['ferret', 'move', id, '-a', 'cc-env2']); out(`  retry without --yes -> ${mv2.code}: ${(mv2.out + mv2.err).replace(/\s+/g, ' ').slice(0, 400)}`); }
  await sleep(20000);
  const rec = await call('GET', '/v1/ferrets'); const list = (Array.isArray(rec.json) ? rec.json : (rec.json?.ferrets ?? [])) as { id: string; name?: string; runtime?: string; state?: string }[];
  out(`  ferrets after the move: ${list.map(f => `${f.name ?? f.id.slice(-6)}(${f.id.slice(-6)}) runtime=${f.runtime ?? '?'} state=${f.state ?? '?'}`).join('; ')}`);
  await snap(id, 'step 7: after Copy and continue (same id)', all);
  out(`  ${send(id, 'MK-A5 fifth')}; reply to A5: ${await waitReply(id, 'MK-A5', 60)}`);
  await snap(id, 'step 8: prompt after the move', all);
}

// ================= row 2: reports reach the daemon (turn done, waiting, compaction) and a permission question that stands
if (ROWS.includes('r2')) {
  out('\n=== ROW 2: turn done, waiting (a permission question) and compaction reach the daemon');
  if (proxy === undefined) await settle();
  // usual new-ferret mode, Warden ON
  if (process.env.UT_USUAL !== '0') {
  out('  --- A: usual mode (permissionMode skip), Warden ON');
  await setHarness('skip');
  const a = await startCC('R2-usual', 'MK-B1 hello');
  out(`  ferret ${a}; reply: ${await waitReply(a, 'MK-B1', 60)}; ${await sleep(6000).then(() => kinds(a))}`);
  out(`  typed /compact: ${await typePane(a, '/compact')}`); await sleep(20000);
  out(`  after turn + compaction (expect turn-done, compaction-start, compaction-done): ${kinds(a)}; reports (kind@s): ${mine(a).map(m => m.kind).join(', ')}; compaction asked of the model: ${reqs.filter(r => r.kind === 'compact').length}`);
  await snap(a, 'usual mode', ['MK-B1']);
  const mk0 = join(process.env.UT_ROOT ?? '.', 'marker-u1');
  out(`  ${send(a, 'PERM u1 MK-B2')}`); await sleep(15000);
  out(`  usual mode PERM u1: command ran ${existsSync(mk0) ? readFileSync(mk0, 'utf8').split('\n').filter(l => l !== '').length : 0} time(s); state=${(await record(a)).state}; pane tail: ${shot(paneOf(a)).split('\n').slice(-6).join(' / ').replace(/\s+/g, ' ').slice(0, 260)}`);
  }
  // asking mode: UT_R2 = a (interactive, Warden ON, 60 s, no answer), b (auto, Warden ON), c (interactive, Warden OFF: No then Yes)
  const mode = process.env.UT_MODE ?? 'auto';
  const wardenOn = process.env.UT_WARDEN !== 'off';
  out(`  --- B: a permission mode that asks (permissionMode auto); ferret mode ${mode}; Warden ${wardenOn ? 'ON' : 'OFF'}`);
  await setWarden(wardenOn);
  await setHarness('auto');
  mkdirSync(join(PROJ, '.claude'), { recursive: true });
  writeFileSync(join(PROJ, '.claude', 'settings.json'), JSON.stringify({ permissions: { ask: ['Bash(echo *)'] } }));
  out('  made-up project rule permissions.ask = [Bash(echo *)] so the program asks a person (Claude auto mode alone asks nothing here)');
  const DECLINE = /Warden|declin|denied|not allowed/i;
  const scenario = async (tag: string, answer: 'yes' | 'no' | 'none', holdS: number): Promise<void> => {
    const marker = join(process.env.UT_ROOT ?? '.', `marker-${tag}`);
    const runs = (): number => (existsSync(marker) ? readFileSync(marker, 'utf8').split('\n').filter(l => l !== '').length : 0);
    const id = await startCC(`R2-${tag}`, `PERM ${tag} MK-${tag}`);
    const t0 = Date.now();
    let questionAt = -1; let declinedAt = -1; let escSeen = false;
    for (let t = 0; t <= holdS; t += 2) {
      while (Date.now() - t0 < t * 1000) await sleep(100);
      const s = shot(paneOf(id));
      const q = /Do you want to|proceed\?|1\. Yes|Yes, and/i.test(s);
      if (q && questionAt < 0) questionAt = t;
      const dec = DECLINE.test(s.split('\n').slice(-25).join('\n').replace(/Warden OFF/g, ''));
      if (dec && declinedAt < 0) declinedAt = t;
      const r = await record(id);
      out(`  [${tag}] t+${String(t).padStart(2)}s state=${r.state.padEnd(8)} ${await viewOf(id)} question in pane=${q} decline text=${dec} command ran=${runs()} reports=${mine(id).map(m => m.kind).join(',') || '-'}`);
      void escSeen; escSeen = false;
      if (declinedAt >= 0 && t >= declinedAt + 6 && answer === 'none') break;
    }
    out(`  [${tag}] question first seen at t+${questionAt}s (-1 never); decline text first seen at t+${declinedAt}s (-1 never); pane: ${shot(paneOf(id)).split('\n').slice(-14).join(' / ').replace(/\s+/g, ' ').slice(0, 520)}`);
    if (answer !== 'none') { keyPane(id, answer === 'no' ? 'Escape' : 'Enter'); await sleep(12000); out(`  [${tag}] after answering ${answer.toUpperCase()}: command ran ${runs()} time(s) (expect ${answer === 'yes' ? 1 : 0}); state=${(await record(id)).state}; ${await viewOf(id)}; reports ${kinds(id)}; pane tail: ${shot(paneOf(id)).split('\n').slice(-6).join(' / ').replace(/\s+/g, ' ').slice(0, 240)}`); }
    else out(`  [${tag}] no answer given; command ran ${runs()} time(s); ${await viewOf(id)}; reports ${kinds(id)}`);
  };
  for (const part of (process.env.UT_R2 ?? 'a').split(',')) {
    if (part === 'a') await scenario('askA', 'none', 60);
    if (part === 'b') await scenario('askB', 'none', 60);
    if (part === 'c') { await scenario('askNo', 'no', 24); await scenario('askYes', 'yes', 20); }
  }
  await setHarness('skip');
  await setWarden(true);
  proxyOff();
}

// ================= k2: the raw screen of a Bash permission question at several widths (for the permission card), made-up commands
if (ROWS.includes('k2')) {
  out('\n=== K2: raw tmux capture-pane of a Bash permission question, widths 40 45 80 100 120, a short and a multi-line command');
  await settle();
  await setWarden(false);
  await setHarness('auto');
  mkdirSync(join(PROJ, '.claude'), { recursive: true });
  writeFileSync(join(PROJ, '.claude', 'settings.json'), JSON.stringify({ permissions: { ask: ['Bash(echo *)'] } }));
  const dir = join(process.env.UT_ROOT ?? '.', 'perm-card'); mkdirSync(dir, { recursive: true });
  const scrub = (s: string): string => [PROJ, process.env.UT_ROOT ?? '@@', USER_HOME, HOME].filter(x => x.length > 3).reduce((acc, p) => acc.split(p).join('/work/project'), s).replace(/\/home\/[a-z0-9_-]+/g, '/home/user');
  for (const [variant, prompt] of [['short', 'PERMS MK-ks'], ['multi', 'PERMM MK-km'], ['desc', 'PERMD MK-kd']] as const) {
    const id = await startCC('K2-' + variant, prompt);
    let seen = false;
    for (let i = 0; i < 40 && !seen; i++) { await sleep(2000); seen = /Do you want to|proceed\?|1\. Yes|Yes, and/i.test(shot(paneOf(id))); }
    out('  [' + variant + '] question in pane: ' + seen);
    const p = paneOf(id);
    for (const w of (variant === 'desc' ? [45, 100] : [40, 45, 80, 100, 120])) {
      if (p !== undefined) Bun.spawnSync(['tmux', '-S', p.sock, 'resize-window', '-t', p.target, '-x', String(w), '-y', '50']);
      await sleep(3500);
      const raw = p === undefined ? '' : Bun.spawnSync(['tmux', '-S', p.sock, 'capture-pane', '-p', '-t', p.target], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString();
      const size = p === undefined ? '' : Bun.spawnSync(['tmux', '-S', p.sock, 'display-message', '-p', '-t', p.target, '#{pane_width}x#{pane_height}'], { stdout: 'pipe' }).stdout.toString().trim();
      const text = scrub(raw);
      writeFileSync(join(dir, 'perm-' + variant + '-' + w + 'col.txt'), text);
      out('  [' + variant + ' ' + w + '] pane reported ' + size + '; ' + text.split('\n').length + ' lines; widest line ' + Math.max(...text.split('\n').map(l => l.length)));
    }
    keyPane(id, 'Escape'); await sleep(3000);
  }
  out('  files in ' + dir);
  await setHarness('skip');
  await setWarden(true);
}

// ================= k3: the same screens in other permission modes (tip line, plain dialog), long single line, real blank line
if (ROWS.includes('k3')) {
  out('\n=== K3: raw capture-pane of Bash permission questions by mode; widths 45 and 100');
  await settle();
  await setWarden(false);
  const dir = join(process.env.UT_ROOT ?? '.', 'perm-card'); mkdirSync(dir, { recursive: true });
  const scrub = (s: string): string => [PROJ, process.env.UT_ROOT ?? '@@', USER_HOME, HOME].filter(x => x.length > 3).reduce((acc, p) => acc.split(p).join('/work/project'), s).replace(/\/home\/[a-z0-9_-]+/g, '/home/user');
  const variants: [string, string, boolean][] = [['manual-norule', 'manual', false], ['manual-rule', 'manual', true], ['accept-norule', 'acceptEdits', false], ['auto-norule', 'auto', false]];
  for (const [vname, mode, rule] of variants) {
    const cur = await call('GET', '/v1/config/file?path=harness-claude-code.yaml');
    const put = await call('PUT', '/v1/config/file', { path: 'harness-claude-code.yaml', text: 'permissionMode: ' + mode + '\n', etag: cur.json?.etag ?? '' });
    await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
    out('  [' + vname + '] permissionMode ' + mode + ' -> HTTP ' + put.status + (put.status >= 300 ? ' ' + put.text.slice(0, 200) : '') + '; project rule ' + rule);
    mkdirSync(join(PROJ, '.claude'), { recursive: true });
    writeFileSync(join(PROJ, '.claude', 'settings.json'), JSON.stringify(rule ? { permissions: { ask: ['Bash(echo *)'] } } : {}));
    for (const [pname, prompt] of [['short', 'PERMS MK-a'], ['two', 'PERMT MK-b'], ['long', 'PERML MK-c'], ['blank', 'PERME MK-d']] as const) {
      const id = await startCC('K3-' + vname + '-' + pname, prompt);
      let seen = false;
      for (let i = 0; i < 22 && !seen; i++) { await sleep(2000); seen = /Do you want to|proceed\?|1\. Yes|Yes, and/i.test(shot(paneOf(id))); }
      const p = paneOf(id);
      for (const w of [45, 100]) {
        if (p !== undefined) Bun.spawnSync(['tmux', '-S', p.sock, 'resize-window', '-t', p.target, '-x', String(w), '-y', '50']);
        await sleep(3500);
        const raw = p === undefined ? '' : Bun.spawnSync(['tmux', '-S', p.sock, 'capture-pane', '-p', '-t', p.target], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString();
        writeFileSync(join(dir, vname + '-' + pname + '-' + w + 'col.txt'), scrub(raw));
        if (w === 100) out('  [' + vname + ' ' + pname + '] question seen=' + seen + '; tip line=' + /Tip: auto mode/i.test(raw) + '; auto row=' + /switch to auto mode/i.test(raw) + '; plain=' + /requires approval/i.test(raw) + '; ran ' + (existsSync(join(PROJ, 'notes.txt')) ? 'notes.txt exists' : 'nothing written'));
      }
      keyPane(id, 'Escape'); await sleep(2500);
    }
  }
  await setHarness('skip');
  await setWarden(true);
  out('  files in ' + dir);
}

// ================= k4: Claude's OWN default ("manual") mode reached from the pane (Shift+Tab), one fresh ferret per prompt
if (ROWS.includes('k4')) {
  out('\n=== K4: Shift+Tab to the manual mode, then the Bash question by prompt, widths 45 and 100; a fresh ferret for each prompt');
  await settle();
  await setWarden(false);
  await setHarness('auto');
  mkdirSync(join(PROJ, '.claude'), { recursive: true });
  writeFileSync(join(PROJ, '.claude', 'settings.json'), JSON.stringify({}));
  const dir = join(process.env.UT_ROOT ?? '.', 'perm-card'); mkdirSync(dir, { recursive: true });
  const scrub = (s: string): string => [PROJ, process.env.UT_ROOT ?? '@@', USER_HOME, HOME].filter(x => x.length > 3).reduce((acc, p) => acc.split(p).join('/work/project'), s).replace(/\/home\/[a-z0-9_-]+/g, '/home/user');
  for (const [pname, prompt] of [['short', 'PERMS MK-a'], ['two', 'PERMT MK-b'], ['long', 'PERML MK-c'], ['blank', 'PERME MK-d'], ['desc', 'PERMD MK-e']] as const) {
    const id = await startCC('K4-' + pname, 'MK-idle hello');
    const rp = await waitReply(id, 'MK-idle', 60);
    keyPane(id, 'BTab'); await sleep(2500);
    const foot = shot(paneOf(id)).split('\n').map(l => l.trimEnd()).filter(l => l !== '').slice(-1).join(' ').replace(/\s+/g, ' ');
    out('  [' + pname + '] first reply ' + rp + '; footer after one Shift+Tab: ' + foot.slice(0, 120));
    out('  ' + send(id, prompt));
    let seen = false;
    for (let i = 0; i < 25 && !seen; i++) { await sleep(2000); seen = /Do you want to|proceed\?|1\. Yes|Yes, and/i.test(shot(paneOf(id))); }
    const p = paneOf(id);
    for (const w of [45, 100]) {
      if (p !== undefined) Bun.spawnSync(['tmux', '-S', p.sock, 'resize-window', '-t', p.target, '-x', String(w), '-y', '50']);
      await sleep(3500);
      const raw = p === undefined ? '' : Bun.spawnSync(['tmux', '-S', p.sock, 'capture-pane', '-p', '-t', p.target], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString();
      writeFileSync(join(dir, 'default-' + pname + '-' + w + 'col.txt'), scrub(raw));
      if (w === 100) out('  [default ' + pname + '] question seen=' + seen + '; Tip line=' + /Tip: auto mode/i.test(raw) + '; auto row=' + /switch to auto mode/i.test(raw) + '; rows: ' + raw.split('\n').filter(l => /^\s*[1-4]\. /.test(l)).map(l => l.trim()).join(' | ').slice(0, 300));
    }
    keyPane(id, '4'); await sleep(1500);
  }
  await setHarness('skip');
  await setWarden(true);
  out('  files in ' + dir);
}

// ================= row 11: /clear, a prompt, /resume of the OLD conversation, a prompt, Restart CLI
if (ROWS.includes('r11')) {
  out('\n=== ROW 11: /clear, a prompt, /resume of the OLD conversation, a prompt, Restart CLI');
  if (proxy === undefined) await settle();
  const all = ['MK-R1', 'MK-R2', 'MK-R3', 'MK-R4'];
  const id = await startCC('R11', 'MK-R1 one');
  out(`  ferret ${id}; reply to R1: ${await waitReply(id, 'MK-R1', 60)}`);
  await sleep(4000);
  const old = jsonls().filter(j => j.text.includes('MK-R1'))[0];
  out(`  the OLD conversation file: ${old?.short ?? 'not found'}`);
  await snap(id, 'step 1: first conversation', all);
  out(`  typed /clear: ${await typePane(id, '/clear')}`); await sleep(8000);
  await snap(id, 'step 2: after /clear', all);
  out(`  ${send(id, 'MK-R2 two')}; reply: ${await waitReply(id, 'MK-R2', 60)}`);
  await snap(id, 'step 3: prompt after /clear (new conversation)', all);
  const oldId = old === undefined ? '' : (old.path.split('/').pop() ?? '').replace('.jsonl', '');
  out(`  typed /resume ${oldId.slice(0, 8)}...: ${await typePane(id, `/resume ${oldId}`)}`); await sleep(10000);
  out(`  pane after /resume: ${shot(paneOf(id)).split('\n').slice(-12).join(' / ').replace(/\s+/g, ' ').slice(0, 500)}`);
  await snap(id, 'step 4: after /resume of the old conversation', all);
  out(`  ${send(id, 'MK-R3 three')}; reply: ${await waitReply(id, 'MK-R3', 60)}`);
  await snap(id, 'step 5: prompt after /resume', all);
  const rs = fy(TREE, ['restart', id]); out(`  Restart CLI = fy restart ${id.slice(-6)} -> ${rs.code}: ${(rs.out + rs.err).replace(/\s+/g, ' ').slice(0, 300)}`);
  await sleep(20000);
  await snap(id, 'step 6: after Restart CLI', all);
  out(`  ${send(id, 'MK-R4 four')}; reply: ${await waitReply(id, 'MK-R4', 60)}`);
  await snap(id, 'step 7: prompt after Restart CLI', all);
  out(`  model-side view of each prompt: ${reqs.filter(r => /MK-R\d/.test(r.prompt)).map(r => `${/MK-R\d/.exec(r.prompt)?.[0]}: ${r.n} messages, conversation starts "${r.first.slice(0, 20)}"`).join(' | ')}`);
}


// ================= F rows: /clear is followed ONLY when the new file says where it came from (a derived-from line). A real logged-in Claude writes it; this rig has no login, so a watcher adds ONE line, appended once.
import { appendFileSync, readdirSync as readdirSync2 } from 'node:fs';
import { dirname } from 'node:path';
const recConv = async (id: string): Promise<string> => { const r = await call('GET', '/v1/ferrets/' + id); return String(r.json?.harnessConversation ?? ''); };
const fdFlags = (path: string): string => {
  const res: string[] = [];
  for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) {
    try {
      const cmd = readFileSync('/proc/' + pid + '/cmdline', 'utf8'); if (!/claude/.test(cmd)) continue;
      for (const fd of readdirSync('/proc/' + pid + '/fd')) { try { if (readlinkSync('/proc/' + pid + '/fd/' + fd) === path) { const fl = /flags:\s+(\d+)/.exec(readFileSync('/proc/' + pid + '/fdinfo/' + fd, 'utf8'))?.[1] ?? '?'; res.push('pid ' + pid + ' fd ' + fd + ' flags 0' + fl + (/^\d+$/.test(fl) && (parseInt(fl, 8) & 0o2000) !== 0 ? ' (O_APPEND)' : ' (not O_APPEND)')); } } catch { /* gone */ } }
    } catch { /* gone */ }
  }
  return res.join('; ') || 'no claude pid holds it open';
};
/** the lineage helper of the rig: when a NEW <id>.jsonl appears beside the ferret's own, append ONE derived-from line in the real shape. UT_LINEAGE: clear (default) | none | stranger | other (another ferret's conversation: pass otherConv) | branch. */
const startLineage = (id: string, o: { mode?: string; otherConv?: () => string; vias?: string[]; chain?: string[]; fromMtime?: boolean } = {}): { stop(): void; notes: string[] } => {
  let stopped = false; const notes: string[] = []; const chain = o.chain ?? [];
  void (async () => {
    const mode = o.mode ?? process.env.UT_LINEAGE ?? 'clear';
    let dir: string | undefined; let known = new Set<string>();
    while (!stopped) {
      if (dir === undefined) {
        const conv = await recConv(id);
        const hit = conv === '' ? undefined : jsonls().find(j => j.path.endsWith(conv + '.jsonl'));
        if (hit !== undefined) { dir = dirname(hit.path); known = new Set(readdirSync2(dir)); }
        await sleep(50); continue;
      }
      for (const file of readdirSync2(dir).filter(x => x.endsWith('.jsonl') && !known.has(x))) {
        known.add(file); const newId = file.slice(0, -6); const t = Date.now(); const path = dir + '/' + file;
        let recId = await recConv(id);
        if (o.fromMtime === true) { const cand = readdirSync2(dir).filter(x => x.endsWith('.jsonl') && x !== file).map(x => ({ x, m: statSync(dir + '/' + x).mtimeMs })).sort((a, b) => b.m - a.m)[0]; if (cand !== undefined) recId = cand.x.slice(0, -6); }
        if (mode === 'none') { notes.push('new file ' + newId.slice(0, 8) + ' appeared; mode none: NO line written'); continue; }
        const via = mode === 'branch' ? 'branch' : 'clear';
        const strangerId = mode === 'stranger' ? (process.env.UT_STRANGER ?? crypto.randomUUID()) : mode === 'other' ? (o.otherConv?.() ?? '') : '';
        const earlier = [...new Set([...chain, recId])].filter(x => x !== '');
        const sessions = strangerId !== '' ? [{ type: 'claude_code_session', id: strangerId, via }] : earlier.map((x, i) => ({ type: 'claude_code_session', id: x, via: o.vias?.[i] ?? via }));
        const line = JSON.stringify({ type: 'derived-from', v: 1, sessionId: newId, sessions });
        appendFileSync(path, line + '\n');
        if (strangerId === '' && !chain.includes(recId)) chain.push(recId);
        notes.push('LINE added by the rig, appended after the file appeared (a real Claude writes it near the top): new ' + newId.slice(0, 8) + ' names ' + sessions.map(x => x.id.slice(0, 8) + ':' + x.via).join(',') + ' (' + mode + '), written ' + (Date.now() - t) + ' ms after it was seen; ' + fdFlags(path));
        out('  [rig] ' + notes[notes.length - 1]);
      }
      await sleep(50);
    }
  })();
  return { stop: () => { stopped = true; }, notes };
};
const journalOf = (id: string): string => {
  const dir = join(HOME, 'state/ferrets', id); const lines: string[] = [];
  try { for (const name of readdirSync(dir)) if (/history/.test(name)) for (const l of readFileSync(join(dir, name), 'utf8').split('\n')) if (/conversation_/.test(l)) lines.push(l.replace(/^.*?(conversation_\w+)/, '$1').slice(0, 200)); } catch { /* none */ }
  return lines.length === 0 ? '(no conversation_ line in the journal)' : lines.join(' || ');
};
const derivedCount = (): string => jsonls().map(j => j.short + ':' + (j.text.split('"type":"derived-from"').length - 1)).join(' ');
const FALL = ['MK-F1', 'MK-F2', 'MK-F3', 'MK-F4', 'MK-F5', 'MK-F6', 'MK-F7'];
const fsnap = async (id: string, label: string, mks: string[]): Promise<void> => { await snap(id, label, mks); out('  [' + label + '] journal: ' + journalOf(id) + '; derived-from lines per file: ' + derivedCount()); };
const clearFlow = async (name: string, after: string, lin: { mode?: string; other?: () => string } = {}): Promise<string> => {
  const m = (n: number): string => 'MK-' + name + n;
  const all = [1, 2, 3, 4, 5, 6].map(m);
  const id = await startCC(name, m(1) + ' first');
  const lineage = startLineage(id, { ...(lin.mode === undefined ? {} : { mode: lin.mode }), ...(lin.other === undefined ? {} : { otherConv: lin.other }) });
  out('  [' + name + '] ferret ' + id + '; reply 1: ' + await waitReply(id, m(1), 60));
  out('  ' + send(id, m(2) + ' second') + '; reply 2: ' + await waitReply(id, m(2), 60));
  await fsnap(id, name + ' step 2 before /clear', all);
  const t0 = Date.now(); out('  typed /clear: ' + await typePane(id, '/clear'));
  for (let i = 0; i < 8; i++) { await sleep(2000); out('  [' + name + '] +' + Math.round((Date.now() - t0) / 1000) + 's after /clear: record conversation ' + (await recConv(id)).slice(0, 8)); }
  await fsnap(id, name + ' step 3 after /clear', all);
  out('  ' + send(id, m(3) + ' third') + '; reply 3: ' + await waitReply(id, m(3), 60));
  await fsnap(id, name + ' step 4 prompt after /clear', all);
  out('  typed /compact: ' + await typePane(id, '/compact')); await sleep(20000);
  await fsnap(id, name + ' step 5 after /compact', all);
  out('  ' + send(id, m(4) + ' fourth') + '; reply 4: ' + await waitReply(id, m(4), 60));
  await fsnap(id, name + ' step 6 prompt after compaction', all);
  if (after === 'restart') { const r = fy(TREE, ['restart', id]); out('  Restart CLI -> ' + r.code + ' ' + (r.out + r.err).replace(/\s+/g, ' ').slice(0, 120)); await sleep(20000); await fsnap(id, name + ' step 7 after Restart CLI', all); out('  ' + send(id, m(5) + ' fifth') + '; reply 5: ' + await waitReply(id, m(5), 60)); await fsnap(id, name + ' step 8 prompt after Restart CLI', all); }
  if (after === 'move') { const r = fy(TREE, ['ferret', 'move', id, '-a', 'cc-env2']); out('  Copy and continue (fy ferret move -a cc-env2) -> ' + r.code + ' ' + (r.out + r.err).replace(/\s+/g, ' ').slice(0, 160)); await sleep(20000); await fsnap(id, name + ' step 7 after the move', all); out('  ' + send(id, m(5) + ' fifth') + '; reply 5: ' + await waitReply(id, m(5), 60)); await fsnap(id, name + ' step 8 prompt after the move', all); }
  if (after === 'resume') { const old = jsonls().find(j => j.text.includes(m(1))); const oldId = (old?.path.split('/').pop() ?? '').replace('.jsonl', ''); out('  typed /resume of the OLD conversation ' + oldId.slice(0, 8) + ': ' + await typePane(id, '/resume ' + oldId)); await sleep(10000); await fsnap(id, name + ' step 7 after /resume old', all); out('  ' + send(id, m(5) + ' fifth') + '; reply 5: ' + await waitReply(id, m(5), 60)); await fsnap(id, name + ' step 8 prompt after /resume', all); const r = fy(TREE, ['restart', id]); out('  Restart CLI -> ' + r.code); await sleep(20000); await fsnap(id, name + ' step 9 after Restart CLI', all); out('  ' + send(id, m(6) + ' sixth') + '; reply 6: ' + await waitReply(id, m(6), 60)); await fsnap(id, name + ' step 10 prompt after Restart CLI', all); }
  lineage.stop();
  return id;
};
// ================= x rows (H head): after ONE /clear, five messages: each once at the model, once in the chat, delivery ticks; x1 = derived-from line, x2 = none, x3 = line + Restart CLI + one more
for (const row of ROWS.filter(r => /^x[1-3]$/.test(r))) {
  const name = 'X' + row.slice(1); const mode = row === 'x2' ? 'none' : 'clear';
  out('\n=== ROW ' + row.toUpperCase() + ': /clear then five messages (' + (mode === 'none' ? 'NO derived-from line' : 'derived-from line added by the rig') + (row === 'x3' ? ', then Restart CLI and one more' : '') + ')');
  if (proxy === undefined) await settle();
  const m = (n: number): string => 'MK-' + name + 'm' + n;
  const id = await startCC(name, m(0) + ' first'); const lineage = startLineage(id, { mode });
  out('  ferret ' + id + '; first reply: ' + await waitReply(id, m(0), 60)); out('  CONTROL before /clear: model requests carrying the first message: ' + reqs.filter(r => r.prompt.includes(m(0))).length);
  const oldConv = await recConv(id); out('  conversation BEFORE /clear: ' + oldConv.slice(0, 8));
  out('  typed /clear: ' + await typePane(id, '/clear')); await sleep(12000);
  out('  record conversation after /clear + 12 s: ' + (await recConv(id)).slice(0, 8) + '; journal: ' + journalOf(id));
  const oneMessage = async (n: number): Promise<void> => {
    const mk = m(n); const t0 = Date.now();
    out('  ' + send(id, mk + ' say it'));
    const ok = await waitReply(id, mk, 70); await sleep(5000);
    const atModel = reqs.filter(r => r.prompt.includes(mk) && r.at >= t0).length;
    const q = fy(TREE, ['queue', id]); const qLine = (q.out + q.err).split('\n').filter(l => l.includes(mk.slice(0, 14)) || /✓|✗|waiting|arrived|read/.test(l)).slice(-3).join(' | ').replace(/\s+/g, ' ').slice(0, 260);
    out('  [msg ' + n + ' ' + mk + '] MEMORY (every MK- word the model had in its context for this message): ' + (reqs.filter(r => r.prompt.includes(mk)).slice(-1)[0]?.ctx ?? '-'));
    out('  [msg ' + n + ' ' + mk + '] reply seen ' + ok + '; model requests carrying it: ' + atModel + ' (prompt text at the model, new request count); in the chat: sent x' + countIn(transcriptOf(id), mk) + ', reply x' + countIn(transcriptOf(id), 'REPLY(' + mk + ')') + '; in the conversation files: ' + whereMarker(mk) + '; in the OLD file ' + oldConv.slice(0, 8) + ': ' + (jsonls().find(j => j.path.includes(oldConv))?.text.split(mk).length ?? 1) + ' hit(s) -1; ticks/queue: ' + qLine);
  };
  for (let n = 1; n <= 5; n++) await oneMessage(n);
  if (row !== 'x1') { const r = fy(TREE, ['restart', id]); out('  Restart CLI -> ' + r.code + ' ' + (r.out + r.err).replace(/\s+/g, ' ').slice(0, 120)); await sleep(20000); await oneMessage(6); await oneMessage(7); }
  await snap(id, row + ' end', [1, 2, 3, 4, 5, 6, 7].map(m));
  lineage.stop();
}
// ================= x4 / x5 (H head): the CHAT PAGE in real Chrome after /clear, messages typed INTO THE PAGE; x4 = derived-from line, x5 = no line then Restart CLI and one more
for (const row of ROWS.filter(r => /^x[45]$/.test(r))) {
  const name = 'X' + row.slice(1); const mode = row === 'x5' ? 'none' : 'clear';
  out('\n=== ROW ' + row.toUpperCase() + ': the chat page in Chrome 390 px, /clear, five messages typed into the page' + (mode === 'none' ? ' (NO derived-from line), Restart CLI, one more' : ' (derived-from line added by the rig)'));
  if (proxy === undefined) await settle();
  const m = (n: number): string => 'MK-' + name + 'm' + n;
  const id = await startCC(name, m(0) + ' first'); const lineage = startLineage(id, { mode });
  out('  ferret ' + id + '; first reply: ' + await waitReply(id, m(0), 60));
  const { chromium } = await import('playwright-core');
  const treeKey = process.env.UT_SITE_KEY ?? 'hh'; const rootD = process.env.UT_ROOT ?? '.';
  const childTest = join(rootD, 'site-child.test.ts'); const portFile = join(rootD, 'site-port.txt');
  writeFileSync(childTest, "import { test, setDefaultTimeout } from 'bun:test'; import { writeFileSync } from 'node:fs'; import { buildSite, serveSite } from '/home/kirin/updtest/wt-" + treeKey + "/packages/app/tests/realworld/bad-network/site.ts'; setDefaultTimeout(1_800_000); test('serve', async () => { const b = await buildSite('off'); const s = serveSite(b.files); writeFileSync('" + portFile + "', String(s.port)); await Bun.sleep(1_500_000); });\n");
  out('  building the app of tree wt-' + treeKey + ' in a child (bun test) ...');
  const child = Bun.spawn(['bash', '-c', 'cd /home/kirin/updtest/wt-' + treeKey + ' && direnv exec . bun test --timeout 1700000 ' + childTest + ' > ' + rootD + '/site-child.log 2>&1'], { stdout: 'ignore', stderr: 'ignore' });
  for (let i = 0; i < 180 && !existsSync(portFile); i++) await sleep(2000);
  if (!existsSync(portFile)) { out('  SITE BUILD FAILED: ' + (existsSync(rootD + '/site-child.log') ? readFileSync(rootD + '/site-child.log', 'utf8').slice(-400) : 'no log')); continue; }
  const site = { port: Number(readFileSync(portFile, 'utf8')), stop: () => { child.kill('SIGTERM'); } }; const origin = 'http://127.0.0.1:' + site.port;
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const mint = await call('POST', '/v1/pair/code', { form: 'phone' }); const pu = String((mint.json as { pairUrl?: string })?.pairUrl ?? ''); const code = String((mint.json as { code?: string })?.code ?? '');
  const fp = new Map(new URL(pu).hash.slice(1).split(';').slice(1).map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])).get('fp') ?? '';
  await page.goto(origin + '/pair'); await page.evaluate(h => { window.location.hash = h; }, 'v1;url=' + encodeURIComponent('http://127.0.0.1:' + process.env.UT_PORT) + ';code=' + code + ';fp=' + fp);
  await page.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 30000 }); await sleep(1500); await page.getByRole('button', { name: 'Connect', exact: true }).click(); await sleep(5000); out('  5 s after Connect: ' + (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 260));
  await page.getByRole('button', { name: 'Skip for now' }).or(page.locator('[data-first-passkey-offer]')).or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 90_000 }).catch(async () => { out('  PAIRING DID NOT FINISH: ' + (await page.locator('body').innerText()).replace(/\\s+/g, ' ').slice(0, 400)); });
  if (await page.locator('[data-first-passkey-offer]').isVisible().catch(() => false)) await page.getByRole('button', { name: 'Not now' }).click().catch(() => undefined);
  if (await page.getByRole('button', { name: 'Skip for now' }).isVisible().catch(() => false)) await page.getByRole('button', { name: 'Skip for now' }).click();
  await sleep(2000);
  const daemonId = String(((await call('GET', '/v1/pair/identity')).json as { daemonId?: string })?.daemonId ?? '');
  const chatUrl = origin + '/d/' + encodeURIComponent(daemonId) + '/ferrets/' + id + '/chat';
  const clean2 = (s: string): string => s.replace(/\s+/g, ' ').trim();
  const look = async (label: string, mks: string[]): Promise<void> => { const b = clean2(await page.locator('body').innerText()); out('  [chat ' + label + '] drawn messages ' + await page.locator('[data-transcript-kind]').count() + '; ' + mks.map(mk => mk + ': in the page x' + countIn(b, mk) + ' (answer x' + countIn(b, 'REPLY(' + mk + ')') + ')').join(', ')); };
  const typeIn = async (text: string): Promise<void> => { await page.locator('[data-live-editor]').first().fill(text); await page.locator('[data-composer-send]').click(); };
  await page.goto(chatUrl); await sleep(7000); out('  chat opened: ' + clean2(await page.locator('body').innerText()).slice(0, 160));
  await look('before /clear', [m(0)]);
  out('  typed /clear: ' + await typePane(id, '/clear')); await sleep(14000);
  out('  record conversation after /clear: ' + (await recConv(id)).slice(0, 8) + '; journal: ' + journalOf(id));
  await look('after /clear, LIVE (no reload)', [m(0)]);
  const sent: string[] = [];
  const msg = async (n: number): Promise<void> => {
    const mk = m(n); const t0 = Date.now(); sent.push(mk);
    await typeIn(mk + ' say it'); await sleep(mode === 'none' && n <= 5 ? 14000 : 12000); if (mode !== 'none' || n > 5) await waitReply(id, mk, 40);
    const q = fy(TREE, ['queue', id]); const ql = (q.out + q.err).split('\n').filter(l => l.includes(mk)).join(' ').replace(/\s+/g, ' ').slice(0, 90);
    out('  [typed in the page ' + mk + '] model requests ' + reqs.filter(r => r.prompt.includes(mk) && r.at >= t0).length + '; MEMORY: ' + (reqs.filter(r => r.prompt.includes(mk)).slice(-1)[0]?.ctx ?? '-') + '; ticks: ' + ql);
    await look('LIVE after ' + mk, [mk]);
  };
  for (let n = 1; n <= 5; n++) await msg(n);
  await page.reload(); await sleep(8000); await look('after a RELOAD', [m(0), ...sent]);
  if (mode === 'none') {
    const r = fy(TREE, ['restart', id]); out('  Restart CLI -> ' + r.code + ' ' + (r.out + r.err).replace(/\s+/g, ' ').slice(0, 100)); await sleep(22000);
    await look('right after Restart CLI, LIVE', [m(0), ...sent]);
    await msg(6);
    await page.reload(); await sleep(8000); await look('after Restart CLI + a RELOAD', [m(0), ...sent]);
  }
  lineage.stop(); await browser.close(); site.stop();
}
// ================= j (join 7d38d19277): setting cards and the sign-in card, in the chat of a real Claude Code ferret; width from UT_JW
for (const row of ROWS.filter(r => r === 'j')) {
  const W = Number(process.env.UT_JW ?? '390'); const name = 'J' + W;
  out('\n=== ROW J: setting cards and sign-in card, chat page at ' + W + ' px');
  if (proxy === undefined) await settle();
  const { chromium } = await import('playwright-core');
  const rootD = process.env.UT_ROOT ?? '.'; const portFile = join(rootD, 'site-port.txt'); const childTest = join(rootD, 'site-child.test.ts'); const treeKey = process.env.UT_SITE_KEY ?? 'jn';
  writeFileSync(childTest, "import { test, setDefaultTimeout } from 'bun:test'; import { writeFileSync } from 'node:fs'; import { buildSite, serveSite } from '/home/kirin/updtest/wt-" + treeKey + "/packages/app/tests/realworld/bad-network/site.ts'; setDefaultTimeout(2_400_000); test('serve', async () => { const b = await buildSite('off'); const s = serveSite(b.files); writeFileSync('" + portFile + "', String(s.port)); await Bun.sleep(2_000_000); });\n");
  const child = Bun.spawn(['bash', '-c', 'cd /home/kirin/updtest/wt-' + treeKey + ' && direnv exec . bun test --timeout 2300000 ' + childTest + ' > ' + rootD + '/site-child.log 2>&1'], { stdout: 'ignore', stderr: 'ignore' });
  for (let i = 0; i < 180 && !existsSync(portFile); i++) await sleep(2000);
  if (!existsSync(portFile)) { out('  SITE BUILD FAILED'); continue; }
  const origin = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8');
  const id = await startCC(name, 'MK-' + name + ' first'); out('  ferret ' + id); await sleep(15000);
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  const mkPhone = async () => {
    const ctx = await browser.newContext({ viewport: { width: W, height: W < 500 ? 844 : 900 }, deviceScaleFactor: W < 500 ? 2 : 1, isMobile: W < 500, hasTouch: W < 500, serviceWorkers: 'block' });
    const pg = await ctx.newPage();
    const mint = await call('POST', '/v1/pair/code', { form: 'phone' }); const pu = String((mint.json as { pairUrl?: string })?.pairUrl ?? ''); const code = String((mint.json as { code?: string })?.code ?? '');
    const fp = new Map(new URL(pu).hash.slice(1).split(';').slice(1).map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])).get('fp') ?? '';
    await pg.goto(origin + '/pair'); await pg.evaluate(h => { window.location.hash = h; }, 'v1;url=' + encodeURIComponent('http://127.0.0.1:' + process.env.UT_PORT) + ';code=' + code + ';fp=' + fp);
    await pg.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 30000 }); await sleep(1500); await pg.getByRole('button', { name: 'Connect', exact: true }).click();
    await pg.getByRole('button', { name: 'Skip for now' }).or(pg.locator('[data-first-passkey-offer]')).first().waitFor({ timeout: 60_000 }).catch(() => undefined);
    if (await pg.locator('[data-first-passkey-offer]').isVisible().catch(() => false)) await pg.getByRole('button', { name: 'Not now' }).click().catch(() => undefined);
    if (await pg.getByRole('button', { name: 'Skip for now' }).isVisible().catch(() => false)) await pg.getByRole('button', { name: 'Skip for now' }).click();
    return pg;
  };
  const page = await mkPhone();
  const daemonId = String(((await call('GET', '/v1/pair/identity')).json as { daemonId?: string })?.daemonId ?? '');
  const chatUrl = origin + '/d/' + encodeURIComponent(daemonId) + '/ferrets/' + id + '/chat';
  const clean2 = (s: string): string => s.replace(/\s+/g, ' ').trim();
  await page.goto(chatUrl); await sleep(7000);
  if (await page.getByRole('button', { name: 'Not now' }).isVisible().catch(() => false)) await page.getByRole('button', { name: 'Not now' }).click().catch(() => undefined);
  const storeSnap = async (pg: import('playwright-core').Page): Promise<string> => pg.evaluate(() => JSON.stringify(Object.fromEntries(Object.entries(localStorage).filter(([k]) => /layout|setting|menu|notif|needs/i.test(k))))).catch(() => '?');
  const cards = async (pg: import('playwright-core').Page, label: string): Promise<void> => {
    const c = pg.locator('[data-setting-card]'); const n = await c.count(); const rows: string[] = [];
    for (let i = 0; i < n; i++) { const e = c.nth(i); rows.push(i + ':' + (await e.getAttribute('data-setting-card')) + ' "' + clean2(await e.innerText()).slice(0, 170) + '"'); }
    const url = pg.url().replace(/^.*\/d\/[^/]+/, '');
    out('  [' + label + '] cards=' + n + ' | ' + rows.join(' || ') + ' | url ' + url + ' | scroll sideways: ' + (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)));
  };
  const gaps = async (pg: import('playwright-core').Page, label: string): Promise<void> => {
    const info = await pg.evaluate(() => {
      const els = [...document.querySelectorAll('[data-setting-card], [data-transcript-kind]')].filter(e => (e as HTMLElement).offsetParent !== null);
      const rows = els.map(e => { const r = e.getBoundingClientRect(); return { kind: e.getAttribute('data-setting-card') ? 'card:' + e.getAttribute('data-setting-card') : 'row:' + e.getAttribute('data-transcript-kind'), top: Math.round(r.top), bottom: Math.round(r.bottom), text: (e.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50) }; }).sort((a, b) => a.top - b.top);
      const signBtns = [...document.querySelectorAll('button, a')].filter(b => /^Sign in/i.test((b.textContent ?? '').trim()) && (b as HTMLElement).offsetParent !== null).map(b => { let p: Element | null = b; const attrs: string[] = []; for (let i = 0; i < 6 && p; i++, p = p.parentElement) attrs.push(p.tagName.toLowerCase() + [...p.attributes].filter(a => a.name.startsWith('data-')).map(a => '[' + a.name + ']').join('')); const r = b.getBoundingClientRect(); return { text: (b.textContent ?? '').trim().slice(0, 30), top: Math.round(r.top), h: Math.round(r.height), path: attrs.join(' < ') }; });
      return { rows, signBtns, H: window.innerHeight };
    }).catch(() => ({ rows: [] as { kind: string; top: number; bottom: number; text: string }[], signBtns: [] as { text: string; top: number; h: number; path: string }[], H: 0 }));
    out('  [' + label + '] viewport H ' + info.H + '; rows: ' + info.rows.slice(-6).map((r, i, a) => r.kind + ' ' + r.top + '..' + r.bottom + (i > 0 ? ' (gap ' + (r.top - (a[i - 1]?.bottom ?? 0)) + ')' : '') + ' "' + r.text + '"').join(' | '));
    out('  [' + label + '] "Sign in" buttons visible: ' + info.signBtns.length + ' -> ' + info.signBtns.map(b => '"' + b.text + '" top ' + b.top + ' h ' + b.h + ' in ' + b.path).join(' || '));
  };
  const say = async (cmd: string, wait = 16000): Promise<void> => { await page.locator('[data-live-editor]').first().fill('RUNCMD<<' + cmd + '>> go'); await page.locator('[data-composer-send]').click(); await sleep(wait); };
  out('  setting list: ' + (fy(TREE, ['setting', 'ls']).out + fy(TREE, ['setting', 'list']).out).replace(/\s+/g, ' ').slice(0, 500));
  out('  store before: ' + await storeSnap(page));
  // 1
  await say('fy setting set layout.menu bottom'); await cards(page, '1 after the ferret ran the command'); out('  store (nothing should change before Use): ' + await storeSnap(page));
  await page.screenshot({ path: join(rootD, 'j-' + W + '-1.png') });
  // 2 double tap
  const use = page.locator('[data-setting-card="offer"]').last().getByRole('button', { name: /^Use/ }).first();
  out('  Use button label: "' + (await use.innerText().catch(() => '(none)')) + '", height ' + JSON.stringify(await use.boundingBox().catch(() => null)));
  await use.dblclick({ delay: 0 }).catch(e => out('  dblclick failed: ' + String(e).slice(0, 100))); await sleep(4000);
  await cards(page, '2 after a double tap on Use'); out('  store after Use: ' + await storeSnap(page));
  await page.screenshot({ path: join(rootD, 'j-' + W + '-2.png') });
  // 3 undo twice fast
  const undo = page.getByRole('button', { name: 'Undo' }).last();
  out('  Undo height ' + JSON.stringify(await undo.boundingBox().catch(() => null)));
  await undo.dblclick({ delay: 0 }).catch(e => out('  undo dblclick failed: ' + String(e).slice(0, 100))); await sleep(4000);
  await cards(page, '3 after Undo (double)'); out('  store after Undo: ' + await storeSnap(page));
  // 4 same ask again further down
  await say('fy setting set layout.menu bottom'); await cards(page, '4 asked again further down');
  // 5 open again
  const again = page.getByRole('button', { name: 'Open again' }).first();
  if ((await again.count()) > 0) { const s0 = await storeSnap(page); await again.click(); await sleep(2500); await cards(page, '5 after Open again'); out('  store unchanged by Open again: ' + ((await storeSnap(page)) === s0)); } else out('  5: NO "Open again" button');
  // 6 needs-you off
  await say('fy setting set ferrets.needs-you off'); await cards(page, '6 needs-you off (command as guessed)'); out('  body words about hearing: ' + (clean2(await page.locator('body').innerText()).match(/[^.]*(nothing|notif|hear|tell)[^.]*\./gi) ?? []).slice(0, 4).join(' ~ ').slice(0, 500));
  out('  settings a ferret may ask for (fy setting find): ' + fy(TREE, ['setting', 'find']).out.replace(/\s+/g, ' ').slice(0, 700));
  { const lines = fy(TREE, ['setting', 'find']).out.split('\n'); const pick = lines.map(l => l.trim().split(/\s+/)[0] ?? '').filter(w => /machine|computer|daemon|warden|limit|budget|retention|relay|carrier/i.test(w))[0] ?? 'machine.name';
    out('  5 computer setting tried: ' + pick); await say('fy setting set ' + pick + ' 1', 14000); await cards(page, '5 after a computer setting'); out('  5 page words: ' + (clean2(await page.locator('body').innerText()).match(/[^.]*(this computer|machine|cannot|can.t|not a|only|device)[^.]*\./gi) ?? []).slice(-3).join(' ~ ').slice(0, 400)); out('  5 transcript tail: ' + fy(TREE, ['transcript', id, '--json', '--limit', '3']).out.replace(/\s+/g, ' ').slice(-700)); }
  // 7 later failure
  await say("fy setting set layout.menu top; sh -c 'exit 3'"); await cards(page, '7 script failing after the setting command'); out('  store: ' + await storeSnap(page));
  // 8 sign-in card between two settings
  out('  login for the sign-in card: ' + fy(TREE, ['login', 'add', 'claude-code', '--id', 'so', '--no-sign-in', '--yes']).out.replace(/\s+/g, ' ').slice(0, 120));
  await say('fy setting set layout.menu bottom; fy show sign-in so; fy setting set layout.menu top', 20000); await cards(page, '8 two setting commands with a sign-in card between');
  out('  sign-in words on the page: ' + (clean2(await page.locator('body').innerText()).match(/[^.]*sign[ -]?in[^.]*\./gi) ?? []).slice(0, 4).join(' ~ ').slice(0, 500));
  await gaps(page, '8');
  { const pair = await page.evaluate(() => { const els = [...document.querySelectorAll('[data-setting-card], [data-show-sign-in]')].filter(e => (e as HTMLElement).offsetParent !== null).map(e => { const r = e.getBoundingClientRect(); return { k: e.hasAttribute('data-show-sign-in') ? 'SIGNIN' : 'card:' + e.getAttribute('data-setting-card'), top: r.top, bottom: r.bottom }; }).sort((a, b) => a.top - b.top); return els; });
    out('  8 setting cards and sign-in card by position: ' + pair.map((p, i) => p.k + ' ' + Math.round(p.top) + '..' + Math.round(p.bottom) + (i > 0 ? ' (gap above ' + (p.top - (pair[i - 1]?.bottom ?? 0)).toFixed(1) + ' px)' : '')).join(' | '));
    const si = page.locator('[data-show-sign-in]').first(); if ((await si.count()) > 0) { await si.scrollIntoViewIfNeeded(); await sleep(500); } }
  await page.screenshot({ path: join(rootD, 'j-' + W + '-8.png') });
  // 9 sign-in card + needs-you box
  mkdirSync(join(PROJ, '.claude'), { recursive: true }); writeFileSync(join(PROJ, '.claude', 'settings.json'), JSON.stringify({ permissions: { ask: ['Bash(echo *)'] } }));
  await say('echo asking', 4000); await say('fy show sign-in so', 6000);
  const btns = (await page.locator('button').allInnerTexts()).map(clean2).filter(x => x !== ''); out('  9 all buttons on the page now: ' + btns.join(' | ').slice(0, 600));
  await gaps(page, '9 sign-in card + needs-you box'); await page.screenshot({ path: join(rootD, 'j-' + W + '-9.png') });
  // 10 second device
  const p2 = await mkPhone(); await p2.goto(chatUrl); await sleep(7000); await cards(p2, '10 second device'); out('  10 second device says Already: ' + /Already/.test(await p2.locator('body').innerText()) + '; says Only this device: ' + /Only this device/.test(await p2.locator('body').innerText()));
  await p2.goto(origin + '/d/' + encodeURIComponent(daemonId) + '/settings'); await sleep(5000);
  const wide = await p2.evaluate(() => ({ w: window.innerWidth, sw: document.documentElement.scrollWidth, small: [...document.querySelectorAll('button')].filter(b => b.offsetParent !== null).map(b => Math.round(b.getBoundingClientRect().height)).filter(h => h < 44).length, n: [...document.querySelectorAll('button')].filter(b => b.offsetParent !== null).length }));
  out('  10 Settings page at ' + W + ': width ' + wide.w + ' scrollWidth ' + wide.sw + '; buttons ' + wide.n + ', under 44 px: ' + wide.small);
  await browser.close(); child.kill('SIGTERM');
}
for (const row of ROWS.filter(r => r === 'j2')) {
  const W = Number(process.env.UT_JW ?? '390'); const name = 'K' + W;
  out('\n=== ROW J2: a really signed-out (made-up) host login, the box and the card and sign-in card, chat page at ' + W + ' px');
  if (proxy === undefined) await settle();
  const { chromium } = await import('playwright-core');
  const rootD = process.env.UT_ROOT ?? '.'; const portFile = join(rootD, 'site-port.txt'); const childTest = join(rootD, 'site-child.test.ts'); const treeKey = process.env.UT_SITE_KEY ?? 'jn';
  writeFileSync(childTest, "import { test, setDefaultTimeout } from 'bun:test'; import { writeFileSync } from 'node:fs'; import { buildSite, serveSite } from '/home/kirin/updtest/wt-" + treeKey + "/packages/app/tests/realworld/bad-network/site.ts'; setDefaultTimeout(2_400_000); test('serve', async () => { const b = await buildSite('off'); const s = serveSite(b.files); writeFileSync('" + portFile + "', String(s.port)); await Bun.sleep(2_000_000); });\n");
  const child = Bun.spawn(['bash', '-c', 'cd /home/kirin/updtest/wt-' + treeKey + ' && direnv exec . bun test --timeout 2300000 ' + childTest + ' > ' + rootD + '/site-child.log 2>&1'], { stdout: 'ignore', stderr: 'ignore' });
  for (let i = 0; i < 180 && !existsSync(portFile); i++) await sleep(2000);
  if (!existsSync(portFile)) { out('  SITE BUILD FAILED'); continue; }
  const origin = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8');
  mkdirSync(join(USER_HOME, '.claude'), { recursive: true }); writeFileSync(join(USER_HOME, '.claude', 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + server.port } })); const credF = join(USER_HOME, '.claude', '.credentials.json'); writeFileSync(credF, JSON.stringify({ claudeAiOauth: { accessToken: 'made-up-access', refreshToken: 'made-up-refresh', expiresAt: Date.now() + 8 * 3600_000, scopes: ['user:inference'] } }), { mode: 0o600 });
  const id = await startCC(name, 'MK-' + name + ' first', 'cc-host'); out('  ferret ' + id); await sleep(15000);
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  const mkPhone = async () => {
    const ctx = await browser.newContext({ viewport: { width: W, height: W < 500 ? 844 : 900 }, deviceScaleFactor: W < 500 ? 2 : 1, isMobile: W < 500, hasTouch: W < 500, serviceWorkers: 'block' });
    const pg = await ctx.newPage();
    const mint = await call('POST', '/v1/pair/code', { form: 'phone' }); const pu = String((mint.json as { pairUrl?: string })?.pairUrl ?? ''); const code = String((mint.json as { code?: string })?.code ?? '');
    const fp = new Map(new URL(pu).hash.slice(1).split(';').slice(1).map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])).get('fp') ?? '';
    await pg.goto(origin + '/pair'); await pg.evaluate(h => { window.location.hash = h; }, 'v1;url=' + encodeURIComponent('http://127.0.0.1:' + process.env.UT_PORT) + ';code=' + code + ';fp=' + fp);
    await pg.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 30000 }); await sleep(1500); await pg.getByRole('button', { name: 'Connect', exact: true }).click();
    await pg.getByRole('button', { name: 'Skip for now' }).or(pg.locator('[data-first-passkey-offer]')).first().waitFor({ timeout: 60_000 }).catch(() => undefined);
    if (await pg.locator('[data-first-passkey-offer]').isVisible().catch(() => false)) await pg.getByRole('button', { name: 'Not now' }).click().catch(() => undefined);
    if (await pg.getByRole('button', { name: 'Skip for now' }).isVisible().catch(() => false)) await pg.getByRole('button', { name: 'Skip for now' }).click();
    return pg;
  };
  const page = await mkPhone();
  const daemonId = String(((await call('GET', '/v1/pair/identity')).json as { daemonId?: string })?.daemonId ?? '');
  const chatUrl = origin + '/d/' + encodeURIComponent(daemonId) + '/ferrets/' + id + '/chat';
  const clean2 = (s: string): string => s.replace(/\s+/g, ' ').trim();
  await page.goto(chatUrl); await sleep(7000);
  if (await page.getByRole('button', { name: 'Not now' }).isVisible().catch(() => false)) await page.getByRole('button', { name: 'Not now' }).click().catch(() => undefined);
  const storeSnap = async (pg: import('playwright-core').Page): Promise<string> => pg.evaluate(() => JSON.stringify(Object.fromEntries(Object.entries(localStorage).filter(([k]) => /layout|setting|menu|notif|needs/i.test(k))))).catch(() => '?');
  const cards = async (pg: import('playwright-core').Page, label: string): Promise<void> => {
    const c = pg.locator('[data-setting-card]'); const n = await c.count(); const rows: string[] = [];
    for (let i = 0; i < n; i++) { const e = c.nth(i); rows.push(i + ':' + (await e.getAttribute('data-setting-card')) + ' "' + clean2(await e.innerText()).slice(0, 170) + '"'); }
    const url = pg.url().replace(/^.*\/d\/[^/]+/, '');
    out('  [' + label + '] cards=' + n + ' | ' + rows.join(' || ') + ' | url ' + url + ' | scroll sideways: ' + (await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)));
  };
  const gaps = async (pg: import('playwright-core').Page, label: string): Promise<void> => {
    const info = await pg.evaluate(() => {
      const els = [...document.querySelectorAll('[data-setting-card], [data-transcript-kind]')].filter(e => (e as HTMLElement).offsetParent !== null);
      const rows = els.map(e => { const r = e.getBoundingClientRect(); return { kind: e.getAttribute('data-setting-card') ? 'card:' + e.getAttribute('data-setting-card') : 'row:' + e.getAttribute('data-transcript-kind'), top: Math.round(r.top), bottom: Math.round(r.bottom), text: (e.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50) }; }).sort((a, b) => a.top - b.top);
      const signBtns = [...document.querySelectorAll('button, a')].filter(b => /^Sign in/i.test((b.textContent ?? '').trim()) && (b as HTMLElement).offsetParent !== null).map(b => { let p: Element | null = b; const attrs: string[] = []; for (let i = 0; i < 6 && p; i++, p = p.parentElement) attrs.push(p.tagName.toLowerCase() + [...p.attributes].filter(a => a.name.startsWith('data-')).map(a => '[' + a.name + ']').join('')); const r = b.getBoundingClientRect(); return { text: (b.textContent ?? '').trim().slice(0, 30), top: Math.round(r.top), h: Math.round(r.height), path: attrs.join(' < ') }; });
      return { rows, signBtns, H: window.innerHeight };
    }).catch(() => ({ rows: [] as { kind: string; top: number; bottom: number; text: string }[], signBtns: [] as { text: string; top: number; h: number; path: string }[], H: 0 }));
    out('  [' + label + '] viewport H ' + info.H + '; rows: ' + info.rows.slice(-6).map((r, i, a) => r.kind + ' ' + r.top + '..' + r.bottom + (i > 0 ? ' (gap ' + (r.top - (a[i - 1]?.bottom ?? 0)) + ')' : '') + ' "' + r.text + '"').join(' | '));
    out('  [' + label + '] "Sign in" buttons visible: ' + info.signBtns.length + ' -> ' + info.signBtns.map(b => '"' + b.text + '" top ' + b.top + ' h ' + b.h + ' in ' + b.path).join(' || '));
  };
  const say = async (cmd: string, wait = 16000): Promise<void> => { await page.locator('[data-live-editor]').first().fill('RUNCMD<<' + cmd + '>> go'); await page.locator('[data-composer-send]').click(); await sleep(wait); };
  out('  ferret login: ' + String(((await call('GET', '/v1/ferrets/' + id)).json as { login?: string })?.login));
  const boxes = async (label: string): Promise<void> => { const info = await page.evaluate(() => { const bs = [...document.querySelectorAll('button, a')].filter(b => /sign in/i.test((b.textContent ?? '').trim()) && (b as HTMLElement).offsetParent !== null).map(b => { let p: Element | null = b; const attrs: string[] = []; for (let i = 0; i < 7 && p; i++, p = p.parentElement) attrs.push(p.tagName.toLowerCase() + [...p.attributes].filter(x => x.name.startsWith('data-')).map(x => '[' + x.name + ']').join('')); const r = b.getBoundingClientRect(); return (b.textContent ?? '').trim().slice(0, 30) + ' top ' + Math.round(r.top) + ' h ' + Math.round(r.height) + ' in ' + attrs.join(' < '); }); return bs; }); out('  [' + label + '] visible sign-in buttons: ' + info.length + ' -> ' + info.join(' || ')); out('  [' + label + '] body near composer: ' + clean2(await page.locator('body').innerText()).slice(-420)); };
  await boxes('before: login signed in');
  const say2 = async (cmd: string, wait = 14000): Promise<void> => { await page.locator('[data-live-editor]').first().fill('RUNCMD<<' + cmd + '>> go'); await page.locator('[data-composer-send]').click(); await sleep(wait); };
  await say2('fy show sign-in', 12000); await boxes('card asked while the login is still signed in');
  writeFileSync(credF, JSON.stringify({ claudeAiOauth: { accessToken: 'made-up-access', refreshToken: 'made-up-refresh', expiresAt: Date.now() - 3600_000, scopes: ['user:inference'] } }), { mode: 0o600 });
  out('  made-up sign-in file now expired; login status: ' + fy(TREE, ['login', 'ls']).out.replace(/\s+/g, ' ').slice(0, 300)); await sleep(20000);
  await page.reload(); await sleep(7000); await boxes('login signed out, no card yet');
  await page.screenshot({ path: join(rootD, 'j2-' + W + '-box.png') });
  await say2('fy show sign-in', 14000); await boxes('login signed out + the card');
  { const pair = await page.evaluate(() => [...document.querySelectorAll('[data-setting-card], [data-show-sign-in]')].filter(e => (e as HTMLElement).offsetParent !== null).map(e => { const r = e.getBoundingClientRect(); return (e.hasAttribute('data-show-sign-in') ? 'SIGNIN' : 'card') + ' ' + Math.round(r.top) + '..' + Math.round(r.bottom); }).join(' | ')); out('  positions: ' + pair); }
  await page.screenshot({ path: join(rootD, 'j2-' + W + '-both.png') });
  await browser.close(); child.kill('SIGTERM');
}
for (const row of ROWS.filter(r => r === 'ag')) {
  const W = Number(process.env.UT_JW ?? '390'); const name = 'AG' + W; const withTerm = process.env.UT_AGT === '1';
  out('\n=== ROW AG: the turn-end [attention check] with half-typed words, page ' + W + ' px' + (withTerm ? ' + the ferret\'s own terminal' : ''));
  out('  plugin on board: ' + fy(TREE, ['plugin', 'on', 'board']).out.slice(0, 90).replace(/\s+/g, ' '));
  await stopDaemon('SIGTERM'); const upAg = await startDaemon('ag2', TREE); out('  daemon restarted ready=' + upAg.ready); await sleep(4000);
  if (proxy === undefined) await settle();
  const { chromium } = await import('playwright-core');
  const rootD = process.env.UT_ROOT ?? '.'; const portFile = join(rootD, 'site-port.txt'); const childTest = join(rootD, 'site-child.test.ts'); const treeKey = process.env.UT_SITE_KEY ?? 'jn';
  writeFileSync(childTest, "import { test, setDefaultTimeout } from 'bun:test'; import { writeFileSync } from 'node:fs'; import { buildSite, serveSite } from '/home/kirin/updtest/wt-" + treeKey + "/packages/app/tests/realworld/bad-network/site.ts'; setDefaultTimeout(2_400_000); test('serve', async () => { const b = await buildSite('off'); const s = serveSite(b.files); writeFileSync('" + portFile + "', String(s.port)); await Bun.sleep(2_000_000); });\n");
  const child = Bun.spawn(['bash', '-c', 'cd /home/kirin/updtest/wt-' + treeKey + ' && direnv exec . bun test --timeout 2300000 ' + childTest + ' > ' + rootD + '/site-child.log 2>&1'], { stdout: 'ignore', stderr: 'ignore' });
  for (let i = 0; i < 180 && !existsSync(portFile); i++) await sleep(2000);
  if (!existsSync(portFile)) { out('  SITE BUILD FAILED'); continue; }
  const origin = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8');
  const id = await startCC(name, 'MK-' + name + ' first'); out('  ferret ' + id); await sleep(15000);
  out('  agenda help: ' + fy(TREE, ['agenda', '--help']).out.replace(/\s+/g, ' ').slice(0, 700));
  out('  agenda mode before: ' + (fy(TREE, ['agenda', 'mode', '--ferret', id]).out + '').replace(/\s+/g, ' ').slice(0, 160)); { const r = fy(TREE, ['agenda', 'mode', 'on', '--ferret', id]); out('  agenda mode on: rc=' + r.code + ' ' + (r.out + r.err).replace(/\s+/g, ' ').slice(0, 200)); } out('  agenda mode after: ' + (fy(TREE, ['agenda', 'mode', '--ferret', id]).out + '').replace(/\s+/g, ' ').slice(0, 160));
  out('  ferret record agenda-ish fields: ' + (await record(id)).fields.split(' ').filter(f => /agenda/i.test(f)).join(' '));
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: W, height: W < 500 ? 844 : 900 }, deviceScaleFactor: W < 500 ? 2 : 1, isMobile: W < 500, hasTouch: W < 500, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  { const mint = await call('POST', '/v1/pair/code', { form: 'phone' }); const pu = String((mint.json as { pairUrl?: string })?.pairUrl ?? ''); const code = String((mint.json as { code?: string })?.code ?? '');
    const fp = new Map(new URL(pu).hash.slice(1).split(';').slice(1).map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])).get('fp') ?? '';
    await page.goto(origin + '/pair'); await page.evaluate(h => { window.location.hash = h; }, 'v1;url=' + encodeURIComponent('http://127.0.0.1:' + process.env.UT_PORT) + ';code=' + code + ';fp=' + fp);
    await page.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 30000 }); await sleep(1500); await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByRole('button', { name: 'Skip for now' }).or(page.locator('[data-first-passkey-offer]')).first().waitFor({ timeout: 60_000 }).catch(() => undefined);
    if (await page.locator('[data-first-passkey-offer]').isVisible().catch(() => false)) await page.getByRole('button', { name: 'Not now' }).click().catch(() => undefined);
    if (await page.getByRole('button', { name: 'Skip for now' }).isVisible().catch(() => false)) await page.getByRole('button', { name: 'Skip for now' }).click(); }
  const daemonId = String(((await call('GET', '/v1/pair/identity')).json as { daemonId?: string })?.daemonId ?? '');
  const chatUrl = origin + '/d/' + encodeURIComponent(daemonId) + '/ferrets/' + id + '/chat';
  await page.goto(chatUrl); await sleep(7000);
  if (await page.getByRole('button', { name: 'Not now' }).isVisible().catch(() => false)) await page.getByRole('button', { name: 'Not now' }).click().catch(() => undefined);
  const nudges = async (): Promise<string> => { const t = transcriptOf(id); const s = ((await call('GET', '/v1/ferrets/' + id + '/sends')).text); const sendNudges = (s.match(/attention check/g) ?? []).length; return 'transcript x' + countIn(t, '[attention check]') + '; ledger x' + sendNudges + '; queue (last 2): ' + (fy(TREE, ['queue', id]).out + '').split('\n').filter(l => l.trim() !== '').slice(-2).map(l => l.replace(/\s+/g, ' ').slice(0, 170)).join(' | '); };
  const box = async (): Promise<string> => await page.locator('[data-live-editor]').first().innerText().catch(() => '(no box)');
  const send = async (text: string): Promise<void> => { await page.locator('[data-live-editor]').first().fill(text); await page.locator('[data-composer-send]').click(); };
  // A: no half words
  out('  [A before] ' + await nudges()); await send('MK-A1 which colour is the sky? answer in words'); await sleep(25000);
  out('  [A 25 s after the question] reply seen: ' + (await waitReply(id, 'MK-A1', 5)) + '; ' + await nudges()); await sleep(45000); out('  [A 70 s later] ' + await nudges());
  if (process.env.UT_AGA) {
    if (process.env.UT_AGA === '1') { await send('MK-A2 LONGA why is the sky blue in daytime?'); await sleep(40000); out('  [A2 long answer after 8 s, 40 s later] reply seen: ' + (await waitReply(id, 'MK-A2', 30)) + '; ' + await nudges()); await sleep(40000); out('  [A2 80 s later] ' + await nudges()); }
    await send('MK-D1 DLY1 what colour is the grass today?'); await sleep(35000); out('  [D1 answer after 1 s, 35 s later] reply seen: ' + (await waitReply(id, 'MK-D1', 20)) + '; ' + await nudges());
    await send('MK-D2 DLY2 what colour is the sea today?'); await sleep(35000); out('  [D2 answer after 2 s, 35 s later] reply seen: ' + (await waitReply(id, 'MK-D2', 20)) + '; ' + await nudges());
    await send('MK-A3 which colour is the sky? answer in words'); await sleep(40000); out('  [A3 fast one again, 40 s] reply seen: ' + (await waitReply(id, 'MK-A3', 20)) + '; ' + await nudges()); await sleep(30000); out('  [A3 70 s] ' + await nudges());
    await browser.close(); child.kill('SIGTERM'); continue;
  }
  // B: half words in the page's box while the turn runs
  await send('MK-B1 SLOW3 which colour is the grass?'); await sleep(3500); await page.locator('[data-live-editor]').first().fill('half typed words HB'); const boxB0 = await box(); out('  [B typing] box now: "' + boxB0.trim() + '"');
  await sleep(35000); out('  [B 35 s after] reply seen: ' + (await waitReply(id, 'MK-B1', 5)) + '; box: "' + (await box()).trim() + '"; ' + await nudges()); await sleep(45000); out('  [B 80 s after] box: "' + (await box()).trim() + '"; ' + await nudges());
  await page.screenshot({ path: join(U, 'ag-' + W + '-B.png') });
  await page.locator('[data-live-editor]').first().fill('');
  if (withTerm) {
    // C: words typed in the ferret's own terminal (no Enter) while the turn runs
    await send('MK-C1 SLOW3 which colour is the sea?'); await sleep(3500);
    const p = paneOf(id); out('  [C] pane found: ' + (p !== undefined)); if (p !== undefined) Bun.spawnSync(['tmux', '-S', p.sock, 'send-keys', '-t', p.target, '-l', 'half typed words HT']);
    await sleep(30000); out('  [C 30 s after the turn] reply seen: ' + (await waitReply(id, 'MK-C1', 40)) + '; pane has the words: ' + shot(p).includes('half typed words HT') + '; ' + await nudges());
    await sleep(60000); out('  [C 90 s after] pane still has the words: ' + shot(p).includes('half typed words HT') + '; ' + await nudges());
    keyPane(id, 'C-u'); await sleep(25000); out('  [C 25 s after the box was emptied] pane has the words: ' + shot(p).includes('half typed words HT') + '; ' + await nudges());
    await sleep(40000); out('  [C 65 s after emptied] ' + await nudges());
  }
  await browser.close(); child.kill('SIGTERM');
}
for (const row of ROWS.filter(r => /^f/.test(r))) {
  out('\n=== ROW ' + row.toUpperCase() + ' (line added by the rig, appended after the file appeared; a real Claude writes it near the top)');
  if (proxy === undefined) await settle();
  if (row === 'f1') await clearFlow('F1', 'none');
  if (row === 'f2r') await clearFlow('F2R', 'restart');
  if (row === 'f2m') await clearFlow('F2M', 'move');
  if (row === 'f4old') await clearFlow('F4', 'resume');
  if (row === 'f4') {
    const m = (n: string): string => 'MK-F4' + n;
    const id = await startCC('F4', m('a') + ' first'); const lineage = startLineage(id);
    out('  ferret ' + id + '; reply a: ' + await waitReply(id, m('a'), 60));
    out('  ' + send(id, m('b') + ' second') + '; reply b: ' + await waitReply(id, m('b'), 60));
    const oldId = await recConv(id); out('  the OLD conversation (record before /clear): ' + oldId.slice(0, 8));
    out('  typed /clear: ' + await typePane(id, '/clear')); await sleep(12000);
    out('  after /clear + the rig line: record ' + (await recConv(id)).slice(0, 8) + '; journal: ' + journalOf(id));
    out('  typed /resume of the OLD conversation: ' + await typePane(id, '/resume ' + oldId)); await sleep(12000);
    await fsnap(id, 'F4 after /resume of the old one', ['MK-F4a', 'MK-F4b', 'MK-F4x']);
    const turnFiles = (): string[] => Bun.spawnSync(['find', HOME, '-path', '*' + id + '*', '-name', 'turn-*.md'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '').map(p => p.split('/').pop() ?? '').sort();
    const before = new Set(turnFiles());
    const t0 = Date.now(); out('  fy send ONE message ' + m('x') + ' at ' + hhmmss() + ' UTC: ' + send(id, m('x') + ' one message'));
    const nWatch = Number(process.env.UT_WATCH_S ?? '300');
    for (let t = 0; t <= nWatch; t += 15) {
      while (Date.now() - t0 < t * 1000) await sleep(200);
      const newTurn = turnFiles().filter(x => !before.has(x));
      const scroll = Bun.spawnSync(['tmux', '-S', paneOf(id)?.sock ?? '', 'capture-pane', '-p', '-S', '-3000', '-t', paneOf(id)?.target ?? ''], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString();
      const typed = newTurn.length === 0 ? -1 : newTurn.reduce((a, n) => a + countIn(scroll.replace(/\s+/g, ''), n.replace(/\s+/g, '')), 0);
      const asked = reqs.filter(r => r.k === 0 && !r.nested && r.prompt.includes(m('x'))).length;
      const q = fy(TREE, ['queue', id]); const tr = transcriptOf(id);
      out('  [F4 watch +' + String(t).padStart(3) + 's] record ' + (await recConv(id)).slice(0, 8) + ' state=' + (await record(id)).state + '; new turn files ' + JSON.stringify(newTurn) + '; typed text seen in the pane scrollback x' + typed + '; model asked for it (new-prompt requests) x' + asked + '; transcript: reply x' + countIn(tr, 'REPLY(' + m('x') + ')') + ' of ' + chatMessages(id) + '; fy queue: ' + (q.out + q.err).replace(/\s+/g, ' ').slice(0, 140));
    }
    await fsnap(id, 'F4 after the 5 minute watch', ['MK-F4a', 'MK-F4b', 'MK-F4x']);
    lineage.stop();
  }
  if (row === 'f8') {
    const m = (n: string): string => 'MK-F8' + n;
    const all = ['a', 'b', 'c', 'd', 'e'].map(m);
    const id = await startCC('F8', m('a') + ' first'); const lineage = startLineage(id, { fromMtime: true });
    out('  ferret ' + id + '; reply a: ' + await waitReply(id, m('a'), 60));
    const A = await recConv(id); out('  conversation A = ' + A.slice(0, 8));
    await fsnap(id, 'F8 step 1 in A', all);
    out('  typed /clear (A to B): ' + await typePane(id, '/clear')); await sleep(12000);
    out('  record after the first /clear: ' + (await recConv(id)).slice(0, 8) + ' (A is ' + A.slice(0, 8) + ')');
    out('  ' + send(id, m('b') + ' in B') + '; reply b: ' + await waitReply(id, m('b'), 60));
    await fsnap(id, 'F8 step 2 after A to B and a prompt', all);
    out('  typed /resume of A: ' + await typePane(id, '/resume ' + A)); await sleep(10000);
    out('  ' + send(id, m('c') + ' after resume A') + '; reply c: ' + await waitReply(id, m('c'), 60));
    await fsnap(id, 'F8 step 3 after /resume A and a prompt', all);
    out('  typed /clear again (the pane is in A; Claude lists A in the line for D): ' + await typePane(id, '/clear')); await sleep(12000);
    out('  record after the second /clear: ' + (await recConv(id)).slice(0, 8) + '; journal: ' + journalOf(id));
    out('  ' + send(id, m('d') + ' in D') + '; reply d: ' + await waitReply(id, m('d'), 60));
    await fsnap(id, 'F8 step 4 after A to D and a prompt', all);
    out('  ' + send(id, m('e') + ' once more') + '; reply e: ' + await waitReply(id, m('e'), 60));
    await fsnap(id, 'F8 step 5 one more prompt', all);
    out('  model asked for each marker (new-prompt requests, k=0): ' + all.map(x => x + ' x' + reqs.filter(r => r.k === 0 && r.kind === 'plain' && r.prompt.includes(x)).length).join(', '));
    lineage.stop();
  }
  if (row === 'f5s') { out('  F5: the line names a made-up STRANGER id'); await clearFlow('F5S', 'none', { mode: 'stranger' }); }
  if (row === 'f5o') {
    out('  F5: the line names ANOTHER ferret\'s conversation');
    const other = await startCC('F5O-other', 'MK-OTH1 other'); await waitReply(other, 'MK-OTH1', 60);
    const oc = await recConv(other); out('  other ferret ' + other + ' conversation ' + oc.slice(0, 8));
    await clearFlow('F5O', 'none', { mode: 'other', other: () => oc });
    out('  the other ferret afterwards: record ' + (await recConv(other)).slice(0, 8) + ' (was ' + oc.slice(0, 8) + ')');
  }
  if (row === 'f6') {
    const m = (n: string): string => 'MK-F6' + n;
    const id = await startCC('F6', m('a') + ' first'); const lineage = startLineage(id);
    out('  ferret ' + id + '; reply a: ' + await waitReply(id, m('a'), 60));
    out('  just before: ' + send(id, m('b') + ' before'));
    await sleep(300); out('  typed /clear: ' + await typePane(id, '/clear'));
    out('  during: ' + send(id, m('c') + ' during'));
    await sleep(1000); out('  1 s after: ' + send(id, m('d') + ' after'));
    for (const k of ['b', 'c', 'd']) out('  reply ' + k + ': ' + await waitReply(id, m(k), 70));
    await sleep(15000);
    const all = ['a', 'b', 'c', 'd'].map(m);
    await fsnap(id, 'F6 after the three sends', all);
    out('  model asked for each marker (new-prompt requests, k=0): ' + all.map(x => x + ' x' + reqs.filter(r => r.k === 0 && r.kind === 'plain' && r.prompt.includes(x)).length).join(', ') + '; replies in all conversation files: ' + all.map(x => x + ' x' + jsonls().reduce((a, j) => a + countIn(j.text, 'REPLY(' + x + ')'), 0)).join(', '));
    lineage.stop();
  }
  if (row === 'f7') {
    const m = (n: number): string => 'MK-F7' + n;
    const all = [1, 2, 3, 4].map(m);
    const id = await startCC('F7', m(1) + ' first'); const lineage = startLineage(id);
    out('  ferret ' + id + '; reply 1: ' + await waitReply(id, m(1), 60));
    out('  ' + send(id, m(2) + ' second') + '; reply 2: ' + await waitReply(id, m(2), 60));
    out('  typed /clear: ' + await typePane(id, '/clear'));
    for (let i = 0; i < 400 && lineage.notes.length === 0; i++) await sleep(50);
    proxyOff(); const k9 = await stopDaemon('SIGKILL'); out('  daemon pid ' + k9.pid + ' killed -9 right after the line was written (exited=' + k9.exited + ')');
    await sleep(5000);
    const upk = await startDaemon('rpf7', TREE); proxyOn(); out('  daemon started again (ready=' + upk.ready + ' in ' + upk.ms + ' ms); the pane kept running: ' + (paneOf(id) !== undefined));
    await sleep(10000);
    await fsnap(id, 'F7 10 s after the daemon is back', all);
    out('  ' + send(id, m(3) + ' third') + '; reply 3: ' + await waitReply(id, m(3), 60));
    await fsnap(id, 'F7 prompt after the restart', all);
    await sleep(8000); await fsnap(id, 'F7 8 s later', all);
    lineage.stop();
  }
}


// ================= r4: starts \u2014 quiet and busy: the first message once (counted at the model server), no question in the pane, reports counted
if (ROWS.includes('r4')) {
  out('\n=== ROW 4 (U3): Claude Code starts, quiet and busy');
  if (proxy === undefined) await settle();
  const QUESTION_CC = /Do you want to|Do you trust|trust this|Yes, I trust|Choose the text style|Select login|Detected a custom API key|Press Enter to continue|Would you like|\(y\/n\)|Update available|Hooks? need|need review|approve/i;
  const n4 = Number(process.env.UT_N4 ?? '10');
  const res: Record<string, { once: number; question: number; reported: number; total: number; secs: number[]; replied: number }> = { quiet: { once: 0, question: 0, reported: 0, total: 0, secs: [], replied: 0 }, busy: { once: 0, question: 0, reported: 0, total: 0, secs: [], replied: 0 } };
  const burners: ReturnType<typeof Bun.spawn>[] = [];
  const oneStart = async (kind: 'quiet' | 'busy', k: number): Promise<void> => {
    const r = res[kind] as (typeof res)['quiet'];
    const mk = 'MK-' + kind[0]?.toUpperCase() + k;
    const t0 = Date.now();
    const id = await startCC(kind + k, mk + ' hi');
    let reply = false;
    for (let i = 0; i < 120 && !reply; i++) { reply = transcriptOf(id).includes('REPLY(' + mk + ')'); if (!reply) await sleep(500); }
    r.secs.push((Date.now() - t0) / 1000);
    await sleep(6000);
    const tr = transcriptOf(id);
    const asks = reqs.filter(q => q.k === 0 && !q.nested && q.prompt.includes(mk));
    const mainAsks = asks.filter(q => (q.tools ?? 0) > 0).length;
    const files = countIn(tr, 'turn-001.md');
    const pane = paneOf(id); const q = pane === undefined ? false : QUESTION_CC.test(shot(pane));
    let rep = mine(id).length; let late = false;
    if (rep === 0) { await sleep(10_000); rep = mine(id).length; late = rep > 0; }
    r.total++; if (reply) r.replied++;
    if (reply && mainAsks === 1) r.once++;
    if (q) r.question++; if (rep > 0) r.reported++;
    out('  ' + kind + ' ' + k + ': reply ' + reply + '; model asked for the first message: main-loop requests (with tools) ' + mainAsks + ', all requests naming it ' + asks.length + '; transcript names the file x' + files + '; question in pane ' + q + '; reports ' + rep + (late ? ' (late, after 16 s)' : '') + ' [' + mine(id).map(m => m.kind).join(',') + ']; ' + (r.secs[r.secs.length - 1] ?? 0).toFixed(1) + ' s to the reply');
  };
  out('  ' + n4 + ' quiet starts, then ' + n4 + ' busy starts (4 nice-19 CPU burners of my own + one slow ferret mid-turn); load now ' + readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).join(' '));
  for (let k = 1; k <= n4; k++) await oneStart('quiet', k);
  for (let i = 0; i < 4; i++) burners.push(Bun.spawn(['nice', '-n', '19', 'sh', '-c', 'while :; do :; done'], { stdout: 'ignore', stderr: 'ignore' }));
  const slow = await startCC('slow', 'SLOW12 MK-SLOW'); out('  slow ferret ' + slow + ' started (12 x sleep 4 mid-turn); load now ' + readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).join(' '));
  for (let k = 1; k <= n4; k++) await oneStart('busy', k);
  for (const b of burners) b.kill();
  { const tm = readdirSync('/proc').filter(n => /^\d+$/.test(n)).filter(pid => { try { return readFileSync('/proc/' + pid + '/comm', 'utf8').trim() === 'tmux: server' && readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0').includes('FY_HOME=' + HOME); } catch { return false; } }); out('  tmux servers of this home at the end: ' + tm.length + ' (pids ' + tm.join(',') + '); sessions: ' + sockPanes().length + ' panes over ' + new Set(sockPanes().map(p => p.sock)).size + ' socket(s)'); }
  for (const kind of ['quiet', 'busy'] as const) { const r = res[kind] as (typeof res)['quiet']; const sorted = [...r.secs].sort((a, b) => a - b); out('  SUMMARY ' + kind + ': ' + r.total + ' starts; replied ' + r.replied + '; first message asked exactly once ' + r.once + '; question in the pane ' + r.question + '; reported ' + r.reported + '; seconds to reply min ' + (sorted[0] ?? 0).toFixed(1) + ' median ' + (sorted[Math.floor(sorted.length / 2)] ?? 0).toFixed(1) + ' max ' + (sorted[sorted.length - 1] ?? 0).toFixed(1)); }
}


// ================= v3: profile rules (4548): a runtime's profile names instruction items; each rule reaches the program ONCE (start, Restart CLI, resume, helper)
if (ROWS.includes('v3')) {
  out('\n=== ROW V3: profile rules reach Claude Code once (CLAUDE.md of the ferret home + what the model server received)');
  if (proxy === undefined) await settle();
  const cfg = async (path: string, text: string): Promise<string> => {
    const cur = await call('GET', '/v1/config/file?path=' + path);
    const put = await call('PUT', '/v1/config/file', { path, text, etag: cur.json?.etag ?? '' });
    const etag = put.json?.pending?.etag ?? (put.json?.outcome === 'held' ? put.json.etag : undefined);
    const c = await call('POST', '/v1/config/confirm', etag === undefined ? {} : { path, etag }).catch(() => undefined);
    return path + ': PUT ' + put.status + (etag === undefined ? '' : ' held->confirm ' + (c?.status ?? 'none'));
  };
  const y = (t: string, extra = ''): string => extra + 'text: ' + JSON.stringify(t) + '\n';
  const V1 = 'PERSON-RULE-A first words END-A'; const V2 = 'PERSON-RULE-A SECOND words END-A';
  out('  ' + await cfg('instructions/rule-a.yaml', y(V1)));
  out('  ' + await cfg('instructions/rule-c.yaml', y(V1)) + ' (same text as rule-a: must stand once)');
  out('  ' + await cfg('instructions/rule-b.yaml', y('PERSON-RULE-B CODEXONLY-RULE answer in rhymes', 'harness: codex\n')) + ' (Codex-only item: must NOT reach Claude)');
  out('  ' + await cfg('profiles/rp3.yaml', 'contents:\n  - instructions/rule-a\n  - instructions/rule-b\n  - instructions/rule-c\n'));
  out('  ' + await cfg('runtimes/cc-rules.yaml', 'login: cc-env\nprofile: rp3\n'));
  await sleep(3000);
  out('  runtimes: ' + fy(TREE, ['runtime', 'ls']).out.replace(/\s+/g, ' ').slice(0, 260));
  const memFile = (id: string): string => join(HOME, 'state/claude-code/agent-homes', id, 'CLAUDE.md');
  const mem = (id: string): string => (existsSync(memFile(id)) ? readFileSync(memFile(id), 'utf8') : '');
  const show = (label: string, id: string): void => { const m = mem(id); const lastMain = [...reqs].reverse().find(r => (r.tools ?? 0) > 0 && !r.nested); out('  [' + label + '] CLAUDE.md of the ferret home (' + m.length + ' bytes): first-words x' + countIn(m, 'first words') + ', SECOND-words x' + countIn(m, 'SECOND words') + ', Codex-only item x' + countIn(m, 'CODEXONLY-RULE') + '; rule-a title/lines mentioning "rules": ' + m.split('\n').filter(l => /rules-missing|PERSON-RULE/.test(l)).length + '; the model server\'s latest main request: ' + (lastMain?.rules ?? 'none')); };
  const id = await startCC('V3', 'MK-V3a hi', 'cc-rules'); out('  ferret ' + id + ' on runtime cc-rules; reply: ' + await waitReply(id, 'MK-V3a', 60));
  show('start', id);
  out('  ' + await cfg('instructions/rule-a.yaml', y(V2)) + '; ' + await cfg('instructions/rule-c.yaml', y(V2)) + ' (words edited while the ferret runs)');
  await sleep(2000); out('  ' + send(id, 'MK-V3b second')); await waitReply(id, 'MK-V3b', 60); show('running ferret after the edit, no restart (expect still the FIRST words)', id);
  const rs = fy(TREE, ['restart', id]); out('  Restart CLI -> ' + rs.code + ' ' + (rs.out + rs.err).replace(/\s+/g, ' ').slice(0, 100)); await sleep(20000);
  out('  ' + send(id, 'MK-V3c third')); await waitReply(id, 'MK-V3c', 60); show('after Restart CLI (expect SECOND x1, first x0)', id);
  fy(TREE, ['stop', id]); await sleep(5000); const rsm = fy(TREE, ['resume', id]); out('  stop then resume -> ' + rsm.code); await sleep(15000);
  out('  ' + send(id, 'MK-V3d fourth')); await waitReply(id, 'MK-V3d', 60); show('after stop + resume', id);
  const h1 = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'cc-rules', name: 'V3-helper', prompt: 'MK-V3h hi', parent: id });
  out('  helper on the same runtime (POST /v1/ferrets with parent=' + id.slice(-6) + ') -> HTTP ' + h1.status + ' ' + (h1.status >= 300 ? h1.text.slice(0, 160) : ''));
  if (h1.status < 300) { await waitReply(String(h1.json?.id), 'MK-V3h', 60); show('helper on cc-rules', String(h1.json?.id)); }
  const plain = await startCC('V3-plain', 'MK-V3p hi', 'cc-env'); await waitReply(plain, 'MK-V3p', 60); show('runtime cc-env (its profile names no rule)', plain);
  out('  what a ferret on a runtime without these rules says about it: CLAUDE.md lines naming profile/rules: ' + JSON.stringify(mem(plain).split('\n').filter(l => /profile|rules/i.test(l)).slice(0, 4).map(l => l.slice(0, 140))));
}

// ================= d3: a runtime with a made-up project shell (a nix shell of one made-up choice: the package `hello`): a ferret on it starts, finds the shell's program AND fy, signals done, first message once
if (ROWS.includes('d3')) {
  out('\n=== ROW D3: runtime with a project shell (shell proj = nixpkgs package hello)');
  if (proxy === undefined) await settle();
  const cfg = async (path: string, text: string): Promise<string> => {
    const cur = await call('GET', '/v1/config/file?path=' + path);
    const put = await call('PUT', '/v1/config/file', { path, text, etag: cur.json?.etag ?? '' });
    const etag = put.json?.pending?.etag ?? (put.json?.outcome === 'held' ? put.json.etag : undefined);
    const c = await call('POST', '/v1/config/confirm', etag === undefined ? {} : { path, etag }).catch(() => undefined);
    return path + ': PUT ' + put.status + (etag === undefined ? '' : ' held->confirm ' + (c?.status ?? 'none'));
  };
  const flakeDir = join(process.env.UT_ROOT as string, 'projflake'); mkdirSync(flakeDir, { recursive: true });
  const NP = 'https://api.flakehub.com/f/pinned/DeterminateSystems/nixpkgs-weekly/0.1.1139489%2Brev-a349d4b3ce421fa2a68b233bf13609665ebf0884/01a29c3d-cad1-7c41-99a9-b5800f7170fd/source.tar.gz';
  writeFileSync(join(flakeDir, 'flake.nix'), 'import-free: ');
  writeFileSync(join(flakeDir, 'flake.nix'), '{\n  inputs.nixpkgs.url = "' + NP + '";\n  outputs = { self, nixpkgs }: let pkgs = nixpkgs.legacyPackages.x86_64-linux; in { devShells.x86_64-linux.default = pkgs.mkShell { packages = [ pkgs.hello ]; }; };\n}\n');
  for (const g of [['init', '-q', '.'], ['add', '.'], ['-c', 'user.email=ut@example.test', '-c', 'user.name=ut', 'commit', '-q', '-m', 'init']]) Bun.spawnSync(['git', ...g], { cwd: flakeDir, stdout: 'ignore', stderr: 'ignore' });
  const lk = Bun.spawnSync(['nix', '--extra-experimental-features', 'nix-command flakes', 'flake', 'lock'], { cwd: flakeDir, stdout: 'pipe', stderr: 'pipe' });
  out('  nix flake lock in the made-up flake -> ' + lk.exitCode + ' ' + (lk.stdout.toString() + lk.stderr.toString()).replace(/\s+/g, ' ').slice(0, 120));
  for (const g of [['add', '.'], ['-c', 'user.email=ut@example.test', '-c', 'user.name=ut', 'commit', '-q', '-m', 'lock']]) Bun.spawnSync(['git', ...g], { cwd: flakeDir, stdout: 'ignore', stderr: 'ignore' });
  const add = fy(TREE, ['shell', 'add', 'proj', '--flake', 'git+file://' + flakeDir, '--floating', '--yes']);
  out('  fy shell add proj --flake path:<made-up flake with hello> --floating -> ' + add.code + ' ' + (add.out + add.err).replace(/\s+/g, ' ').slice(0, 200));
  const bld = fy(TREE, ['shell', 'build', 'proj']);
  out('  fy shell ls -> ' + (() => { const r = fy(TREE, ['shell', 'ls']); return (r.out + r.err).replace(/\s+/g, ' ').slice(0, 300); })());
  out('  fy shell build proj -> ' + bld.code + ' ' + (bld.out + bld.err).replace(/\s+/g, ' ').slice(0, 200));
  out('  ' + await cfg('runtimes/cc-shell.yaml', 'login: cc-env\nprofile: ferretry-claude\nshell: proj\n'));
  await sleep(3000);
  out('  runtimes: ' + fy(TREE, ['runtime', 'ls']).out.replace(/\s+/g, ' ').slice(0, 260));
  const marker = join(process.env.UT_ROOT as string, 'marker-shell');
  const base = reqs.filter(r => !r.nested && r.kind === 'SHELLCHK').length;
  const id = await startCC('D3', 'SHELLCHK MK-D3a hi', 'cc-shell');
  out('  ferret ' + id + ' on runtime cc-shell; reply: ' + await waitReply(id, 'MK-D3a', 90)); phr('shell ferret', 'MK-D3a');
  const asked = reqs.filter(r => !r.nested && r.kind === 'SHELLCHK' && r.k === 0).length - base;
  out('  first message asked: ' + asked + ' time(s) (model server main-loop requests with step 0)');
  await sleep(2000);
  out('  marker file: ' + JSON.stringify(existsSync(marker) ? readFileSync(marker, 'utf8').split('\n').filter(l => l !== '').map(l => l.slice(0, 220)) : 'NOT WRITTEN'));
  const rec = await call('GET', '/v1/ferrets/' + id);
  out('  record after the signal: state=' + JSON.stringify(rec.json?.state ?? rec.json?.status) + ' done=' + JSON.stringify(rec.json?.done ?? rec.json?.ended ?? null) + ' keys=' + Object.keys(rec.json ?? {}).slice(0, 30).join(','));
  const plain = await startCC('D3-plain', 'SHELLCHK MK-D3p hi', 'cc-env'); await waitReply(plain, 'MK-D3p', 90); await sleep(2000);
  out('  the same check on the plain runtime cc-env (no shell): marker lines now: ' + JSON.stringify(existsSync(marker) ? readFileSync(marker, 'utf8').split('\n').filter(l => l.startsWith('SHELLCHK')).map(l => l.slice(0, 200)) : []));
}

// ================= r4621: Ferretry's own rules in the request (new ferret, helper, a ferret that ran BEFORE a swap old -> new build, then ONE Restart CLI) + the owner's own profile rule
if (ROWS.includes('r4621')) {
  out('\n=== ROW 4621: Ferretry rules in the request: new ferret, helper, pre-swap ferret (+ one Restart CLI), owner rule beside');
  const NEW = process.env.UT_CBIN as string; const OLD = process.env.UT_CBIN_RED as string;
  out('  old build ' + OLD.split('/').pop()?.slice(0, 12) + '  ->  new build ' + NEW.split('/').pop()?.slice(0, 12));
  const cfg = async (path: string, text: string): Promise<string> => {
    const cur = await call('GET', '/v1/config/file?path=' + path);
    const put = await call('PUT', '/v1/config/file', { path, text, etag: cur.json?.etag ?? '' });
    const etag = put.json?.pending?.etag ?? (put.json?.outcome === 'held' ? put.json.etag : undefined);
    const c = await call('POST', '/v1/config/confirm', etag === undefined ? {} : { path, etag }).catch(() => undefined);
    return path + ': PUT ' + put.status + (etag === undefined ? '' : ' held->confirm ' + (c?.status ?? 'none'));
  };
  const ownerRule = 'OWNER-RULE-Z own words END-Z';
  await stopDaemon('SIGTERM'); process.env.UT_CBIN = OLD;
  const upO = await startDaemon('r4621old', TREE); out('  OLD daemon ready=' + upO.ready);
  await sleep(14000);
  out('  ' + await cfg('instructions/rule-z.yaml', 'text: ' + JSON.stringify(ownerRule) + '\n'));
  out('  ' + await cfg('profiles/rpz.yaml', 'contents:\n  - instructions/rule-z\n'));
  out('  ' + await cfg('runtimes/cc-z.yaml', 'login: cc-env\nprofile: rpz\n'));
  await sleep(3000);
  const heads = (id: string): string[] => { const p = join(HOME, 'state/claude-code/agent-homes', id, 'CLAUDE.md'); return existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(l => /^#{1,2} /.test(l)).map(l => l.replace(/^#+ /, '').trim()) : []; };
  const secs = (label: string, id: string, mk: string, hs: string[]): void => {
    const b = [...bodies].reverse().find(x => x.prompt.includes(mk));
    const files = existsSync(join(HOME, 'state/claude-code/agent-homes', id, 'CLAUDE.md')) ? readFileSync(join(HOME, 'state/claude-code/agent-homes', id, 'CLAUDE.md'), 'utf8') : '';
    const count = (t: string, h: string): number => t.split('## ' + h).length - 1 + (t.split('# ' + h).length - 1 - (t.split('## ' + h).length - 1));
    if (b === undefined) { out('  [' + label + '] NOT LOOKED AT: no main request carrying ' + mk); return; }
    const per = hs.map(h => h.slice(0, 26) + '=' + count(b.text, h)).join(' | ');
    out('  [' + label + '] request sections (' + hs.length + ' headings of the ferret file): ' + per + ' || owner rule x' + countIn(b.text, 'OWNER-RULE-Z') + ' || file ' + files.length + ' bytes, owner rule x' + countIn(files, 'OWNER-RULE-Z'));
  };
  const asked = (mk: string): number => bodies.filter(x => x.prompt.includes(mk) && !/tool_result/.test('')).length;
  const pre = await startCC('P4621', 'MK-P1 hi', 'cc-z'); out('  PRE-SWAP ferret ' + pre + ' on the OLD build; reply ' + await waitReply(pre, 'MK-P1', 90)); const hsOld = heads(pre); secs('old build, new ferret', pre, 'MK-P1', hsOld);
  await stopDaemon('SIGTERM'); process.env.UT_CBIN = NEW; const t0 = Date.now();
  const upN = await startDaemon('r4621new', TREE); out('  SWAPPED: new daemon ready=' + upN.ready + ' after ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
  await sleep(14000);
  out('  ' + send(pre, 'MK-P2 after swap, no restart')); out('  pre-swap ferret answers without a restart: ' + await waitReply(pre, 'MK-P2', 90) + '; main requests for that message: ' + bodies.filter(x => x.prompt.includes('MK-P2')).length); secs('pre-swap ferret, after the swap, no restart', pre, 'MK-P2', hsOld);
  const rs = fy(TREE, ['restart', pre]); out('  Restart CLI -> ' + rs.code); await sleep(22000);
  out('  ' + send(pre, 'MK-P3 after restart')); out('  answers after ONE Restart CLI: ' + await waitReply(pre, 'MK-P3', 90)); const hsNew = heads(pre); out('  headings now in the ferret file: ' + hsNew.length + ' (before ' + hsOld.length + '): ' + JSON.stringify(hsNew.map(h => h.slice(0, 30)))); secs('pre-swap ferret after ONE Restart CLI', pre, 'MK-P3', hsNew); phr('pre-swap ferret after ONE Restart CLI', 'MK-P3'); phr('pre-swap ferret before restart (after swap)', 'MK-P2');
  const nw = await startCC('N4621', 'MK-N1 hi', 'cc-z'); out('  NEW ferret ' + nw + ' on the new build; reply ' + await waitReply(nw, 'MK-N1', 90) + '; first message reached the model ' + bodies.filter(x => x.prompt.includes('MK-N1') && !/tool_result/.test(x.text.slice(-300))).length + ' time(s) (main requests naming it, incl. any tool step)'); secs('new ferret', nw, 'MK-N1', heads(nw)); phr('new ferret', 'MK-N1');
  const h1 = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'cc-z', name: 'H4621', prompt: 'MK-H1 hi', parent: nw });
  out('  helper -> HTTP ' + h1.status); if (h1.status < 300) { const hid = String(h1.json?.id); out('  helper reply ' + await waitReply(hid, 'MK-H1', 90)); secs('helper', hid, 'MK-H1', heads(hid)); phr('helper', 'MK-H1'); }
}

// ================= h4635: remove a login that runtimes still use (PR 4635): the daemon's sentences, who moves / goes, by-hash before and after, Cancel changes nothing, running ferrets named
if (ROWS.includes('h4635')) {
  out('\n=== H 4635: remove a login that runtimes still use (made-up logins cc-a / cc-b / cc-c, runtimes ra1 ra2 rb1)');
  const { createHash } = await import('node:crypto');
  const walk = (root: string, label: string, into: Map<string, string>): void => {
    const rec = (dir: string): void => {
      let ents: import('node:fs').Dirent[] = [];
      try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const p = join(dir, e.name);
        if (/(^|\/)(logs|run|tmp|cache|terminals|\.git|node_modules)$/.test(p) || /\.(sock|pid|log|lock)$/.test(e.name) || e.name === 'state.json') continue;
        const key = label + ':' + p.slice(root.length);
        if (e.isSymbolicLink()) into.set(key, 'link->' + readlinkSync(p).slice(-40));
        else if (e.isDirectory()) rec(p);
        else if (e.isFile()) { try { into.set(key, createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 10)); } catch { /* gone */ } }
      }
    };
    rec(root);
  };
  const snapH = (): Map<string, string> => { const m = new Map<string, string>(); walk(HOME, 'home', m); walk(PROJ, 'proj', m); walk(join(USER_HOME, '.claude'), 'claudehome', m); return m; };
  const diffH = (label: string, a: Map<string, string>, b: Map<string, string>, guard: RegExp): void => {
    const ch: string[] = []; const ad: string[] = []; const rm: string[] = [];
    for (const [k, v] of b) { if (!a.has(k)) ad.push(k); else if (a.get(k) !== v) ch.push(k); }
    for (const k of a.keys()) if (!b.has(k)) rm.push(k);
    const bad = [...ch, ...ad, ...rm].filter(k => guard.test(k));
    out(`  [${label}] files: changed ${ch.length}, added ${ad.length}, removed ${rm.length}; GUARDED paths touched: ${bad.length}${bad.length > 0 ? ' -> ' + bad.slice(0, 8).join(' , ') : ''}`);
    for (const [n, l] of [['changed', ch], ['added', ad], ['removed', rm]] as const) if (l.length > 0) out(`     ${n}: ${l.slice(0, 14).join(' | ').slice(0, 900)}${l.length > 14 ? ' …(+' + (l.length - 14) + ')' : ''}`);
  };
  const whichL = (id: string): string => String(envOfFerret(id)?.ANTHROPIC_BASE_URL ?? 'no process').replace(/^.*\//, '');
  const mkL = (id: string, preset = 'custom-gateway'): string => { const r = fy(TREE, ['login', 'add', 'claude-code', '--id', id, '--preset', preset, '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:CC_MADE_UP_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}/x-${id}`, '--env', `ANTHROPIC_MODEL=model-of-${id}`]); return `login ${id} -> ${r.code} ${(r.out + r.err).replace(/\s+/g, ' ').slice(0, 120)}`; };
  for (const id of ['cc-a', 'cc-b', 'cc-c', 'cc-d']) out('  ' + mkL(id)); out('  ' + mkL('cc-x', 'litellm'));
  await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
  out('  login cc-c disabled (an unusable target): ' + (fy(TREE, ['login', 'disable', 'cc-c', '--yes']).code));
  for (const [n, l] of [['ra1', 'cc-a'], ['ra2', 'cc-a'], ['rb1', 'cc-b']] as const) { const r = fy(TREE, ['runtime', 'add', n, '--login', l, '--profile', 'ferretry-claude', '--yes', '--add-another']); out(`  runtime ${n} on ${l} -> ${r.code} ${(r.out + r.err).replace(/\s+/g, ' ').slice(0, 100)}`); }
  await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
  out('  runtimes now: ' + fy(TREE, ['runtime', 'ls']).out.replace(/\s+/g, ' ').slice(0, 600));
  out('  logins now: ' + fy(TREE, ['login', 'ls']).out.replace(/\s+/g, ' ').slice(0, 600));
  const F1 = await startCC('H-F1', 'SLOW20 MK-F1', 'ra1');
  const F2 = await startCC('H-F2', 'MK-F2 hi', 'ra2');
  const F3 = await startCC('H-F3', 'MK-F3 hi', 'rb1');
  out(`  ferrets: F1 ${F1} (on ra1, in the middle of an 80 s turn), F2 ${F2} (ra2, idle), F3 ${F3} (rb1 on cc-b, idle): replies F2 ${await waitReply(F2, 'MK-F2', 60)}, F3 ${await waitReply(F3, 'MK-F3', 60)}; login in F1/F2/F3: ${whichL(F1)}/${whichL(F2)}/${whichL(F3)}`);
  await sleep(4000);
  const guard = new RegExp(`cc-b|rb1|${F3}|proj:|cc-c|cc-d`);
  const quiet = /^(?!.*(state\/tails\/|history-pool\/projects\/)).*$/;
  // login, profile and model of EVERY runtime, as the daemon reports them: what a removal must not change without saying so
  const rtState = (): string => {
    const r = fy(TREE, ['runtime', 'ls', '--json']);
    try {
      const j = JSON.parse(r.out) as unknown; const rows = (Array.isArray(j) ? j : ((j as Record<string, unknown>).runtimes ?? [])) as Array<Record<string, unknown>>;
      return rows.map(x => `${String(x.name)}: login=${JSON.stringify(x.login ?? x.credential ?? x.loginId ?? '?')} profile=${JSON.stringify(x.profile ?? '?')} model=${JSON.stringify(x.model ?? (x.launch as Record<string, unknown> | undefined)?.model ?? '?')}`).sort().join('\n         ');
    } catch { return r.out.replace(/\s+/g, ' ').slice(0, 400) + ' (json not read)'; }
  };
  out('  runtimes (login/profile/model) BEFORE anything:\n         ' + rtState());
  const stage = async (label: string, change: Record<string, unknown>): Promise<{ id?: string; status: number; refused: boolean }> => {
    const r = await call('POST', '/v1/runtimes/proposals', { change });
    const j = r.json ?? {};
    out(`  [${label}] stage -> HTTP ${r.status}; keys ${Object.keys(j).join(',')}`);
    out(`     summary: ${String(j.summary ?? j.error?.message ?? j.message ?? r.text.slice(0, 300)).replace(/\s+/g, ' ').slice(0, 400)}`);
    const cons = Array.isArray(j.consequences) ? j.consequences : [];
    for (const c of cons) out(`     consequence: ${String(c).replace(/\s+/g, ' ').slice(0, 360)}`);
    const pv = j.preview ?? {};
    out(`     preview: kind=${String(pv.kind)} runtimes=${JSON.stringify((pv.runtimes ?? []).map((x: Record<string, unknown>) => ({ name: x.name, launch: String(x.launch ?? '').slice(0, 90) }))).slice(0, 500)}`);
    if (r.status >= 300) out(`     refusal body: ${r.text.replace(/\s+/g, ' ').slice(0, 600)}`);
    return { id: (j.id ?? j.proposalId) as string | undefined, status: r.status, refused: r.status >= 300 };
  };
  let s0 = snapH();
  await stage('S0 today: no choice, runtimes still on it', { kind: 'credential.remove', id: 'cc-a' });
  let s1 = snapH(); diffH('S0 after stage', s0, s1, quiet); s0 = s1;
  await stage('S1 move ra1 to a DISABLED login cc-c', { kind: 'credential.remove', id: 'cc-a', switchRuntimes: { ra1: 'cc-c' }, removeRuntimes: ['ra2'] });
  s1 = snapH(); diffH('S1 after stage', s0, s1, quiet); s0 = s1;
  await stage('S1b move ra1 to a login that does not exist', { kind: 'credential.remove', id: 'cc-a', switchRuntimes: { ra1: 'cc-nope' }, removeRuntimes: ['ra2'] });
  s1 = snapH(); diffH('S1b after stage', s0, s1, quiet); s0 = s1;
  await stage('S2a move ra1 -> cc-b, remove ra2, cc-a (the made one) left out', { kind: 'credential.remove', id: 'cc-a', switchRuntimes: { ra1: 'cc-b' }, removeRuntimes: ['ra2'] });
  s1 = snapH(); diffH('S2a after stage', s0, s1, quiet); s0 = s1;
  const good = await stage('S2 move ra1 -> cc-b, remove ra2 and cc-a (every runtime on the login named)', { kind: 'credential.remove', id: 'cc-a', switchRuntimes: { ra1: 'cc-b' }, removeRuntimes: ['ra2', 'cc-a'] });
  s1 = snapH(); diffH('S2 after stage (CANCEL = the staged change is never applied: nothing may differ)', s0, s1, quiet);
  out(`  F1 right now: ${(await record(F1)).state}; F1 login ${whichL(F1)}`);
  const before = snapH();
  const beforeRt = rtState(); out('  runtimes BEFORE apply (after the stages = Cancel proof):\n         ' + beforeRt);
  const capFiles = ['fleet/bin/cc-c', 'fleet/bin/cc-b', 'fleet/bin/rb1', 'state/usage/quotas/cc-b.json'];
  const cap = (): Map<string, string> => new Map(capFiles.map(rel => { let t = '(missing)'; try { t = readFileSync(join(HOME, rel), 'utf8'); } catch { /* none */ } return [rel, t] as const; }));
  const capBefore = cap();
  if (good.id !== undefined && process.env.UT_H_APPLY !== '0') {
    const ap = await call('POST', `/v1/runtimes/proposals/${good.id}/apply`, {});
    out(`  [S3 APPLY] HTTP ${ap.status}; ${JSON.stringify(ap.json ?? ap.text).replace(/\s+/g, ' ').slice(0, 900)}`);
    await sleep(6000);
    const after = snapH();
    diffH('S3 after apply (guarded = cc-b, rb1, F3, project, cc-c, cc-d must NOT change)', before, after, guard);
    out('  runtimes AFTER apply:\n         ' + rtState());
    { const capAfter = cap(); for (const rel of capFiles) { const a = capBefore.get(rel) ?? ''; const b = capAfter.get(rel) ?? ''; if (a === b) { out(`  content of ${rel}: identical`); continue; } const al = a.split('\n'); const bl = b.split('\n'); const d = bl.map((l, i) => (al[i] === l ? '' : `line ${i + 1}: was [${String(al[i] ?? '').slice(0, 150)}] now [${l.slice(0, 150)}]`)).filter(x => x !== '').slice(0, 5); out(`  content of ${rel}: CHANGED (${al.length} -> ${bl.length} lines); ${d.join(' | ')}`); } }
    out('  logins after:    ' + fy(TREE, ['login', 'ls']).out.replace(/\s+/g, ' ').slice(0, 500));
    out(`  F1 after: state ${(await record(F1)).state}; still on the OLD login (${whichL(F1)}); F2 state ${(await record(F2)).state}; F3 state ${(await record(F3)).state}`);
    for (let i = 0; i < 40 && !(await waitReply(F1, 'MK-F1', 1)); i++) await sleep(3000);
    out('  ' + send(F1, 'MK-F1b after the move')); out(`  F1 answers the next message on the old login: ${await waitReply(F1, 'MK-F1b', 70)}`);
    const rs1 = fy(TREE, ['restart', F1]); out(`  Restart CLI F1 -> ${rs1.code}: ${(rs1.out + rs1.err).replace(/\s+/g, ' ').slice(0, 200)}`); await sleep(22000);
    const restartT = Date.now() - 30000;
    out(`  F1 after Restart CLI: login ${whichL(F1)} (x-cc-b = comes back on the new login); ${send(F1, 'MK-F1c after restart')}; answers ${await waitReply(F1, 'MK-F1c', 70)}`);
    out(`  MODEL F1 asked for BEFORE the move (MK-F1 turn): ${[...new Set(reqs.filter(r => /MK-F1\b/.test(r.prompt) || /MK-F1b/.test(r.prompt)).map(r => r.model))].join(',') || '?'}; AFTER Restart CLI (every streamed request of F1 since the restart, by marker or time): ${[...new Set(reqs.filter(r => r.at > restartT && r.stream && !r.nested && /MK-F1c/.test(r.prompt)).map(r => r.model))].join(',') || '?'} (all models seen since the restart: ${[...new Set(reqs.filter(r => r.at > restartT && r.stream && !r.nested).map(r => r.model))].join(',')}); F3 (rb1 on cc-b, never touched) asked for ${[...new Set(reqs.filter(r => /MK-F3/.test(r.prompt)).map(r => r.model))].join(',') || '?'}`);
    const rs2 = fy(TREE, ['restart', F2]); out(`  Restart CLI F2 (its runtime ra2 was removed) -> ${rs2.code}: ${(rs2.out + rs2.err).replace(/\s+/g, ' ').slice(0, 260)}`);
    out(`  F2 still running: ${(await record(F2)).state}; F3 untouched, answers: ${send(F3, 'MK-F3b')} ${await waitReply(F3, 'MK-F3b', 60)}`);
  }
  // control: a login nobody uses
  out('  [S4b CLI route] fy login rm cc-d --dry-run: ' + (() => { const r = fy(TREE, ['login', 'rm', 'cc-d', '--dry-run']); return `exit ${r.code} ${(r.out + r.err).replace(/\s+/g, ' ').slice(0, 500)}`; })());
  const c0 = snapH();
  const cs = await stage('S4 control: remove cc-d, nothing uses it', { kind: 'credential.remove', id: 'cc-d' });
  if (cs.id !== undefined && process.env.UT_H_APPLY !== '0') { const ap = await call('POST', `/v1/runtimes/proposals/${cs.id}/apply`, {}); out(`  [S4 APPLY] HTTP ${ap.status}; ${JSON.stringify(ap.json ?? ap.text).replace(/\s+/g, ' ').slice(0, 500)}`); await sleep(4000); diffH('S4 after apply', c0, snapH(), new RegExp(`cc-b|rb1|${F3}|proj:|cc-c`)); }
}

// ================= c5: ROW 5, Claude Code half: stop/resume, Restart CLI, daemon restart in the middle of a turn: what the state says, second by second
if (ROWS.includes('c5')) {
  out('\n=== ROW 5 (Claude Code): state (record state / turnState) while a turn is interrupted');
  await settle();
  const turnOf = (id: string): string => { try { return String((JSON.parse(readFileSync(join(HOME, 'state/ferrets', id, 'state.json'), 'utf8')) as Record<string, unknown>).turnState ?? '-'); } catch { return '-'; } };
  const replies = (id: string, mk: string): number => countIn(transcriptOf(id), `REPLY(${mk})`);
  const watch = async (label: string, id: string, mk: string, secs: number, base: number): Promise<void> => {
    const tl: string[] = []; let needs = 0; let replyAt = -1; let calmAt = -1;
    for (let s = 0; s <= secs; s += 2) {
      const st = String((await call('GET', `/v1/ferrets/${id}`).catch(() => ({ json: { state: 'daemon-away' } }))).json?.state); const ts = turnOf(id);
      if (ts === 'needs-input') needs++;
      if (replyAt < 0 && replies(id, mk) > base) replyAt = s;
      if (replyAt >= 0 && calmAt < 0 && ts !== 'working' && st !== 'working') calmAt = s;
      if (s % 4 === 0) tl.push(`${s}s ${st}/${ts}`);
      await sleep(2000);
    }
    out(`  ${label}: ${tl.join(' | ')}`);
    out(`  ${label}: samples saying needs-input (waiting) while no question was asked: ${needs}; reply seen at ${replyAt} s; state back to idle/your-turn at ${calmAt} s (${replyAt >= 0 && calmAt >= 0 ? calmAt - replyAt : 'n/a'} s after the reply); replies now ${replies(id, mk)}`);
  };
  const a = await startCC('C5-stop', 'SLOW10 MK-S1'); await sleep(8000);
  out(`  stop mid-turn: ${(fy(TREE, ['stop', a]).out + '').replace(/\s+/g, ' ').slice(0, 100)}`);
  await watch('after Stop', a, 'MK-S1', 14, 0);
  out(`  resume: ${(fy(TREE, ['resume', a]).out + '').replace(/\s+/g, ' ').slice(0, 100)}`);
  await watch('after resume', a, 'MK-S1', 50, replies(a, 'MK-S1'));
  const b = await startCC('C5-restart', 'SLOW10 MK-S2'); await sleep(8000);
  out(`  Restart CLI mid-turn: ${(fy(TREE, ['restart', b]).out + '').replace(/\s+/g, ' ').slice(0, 120)}`);
  await watch('after Restart CLI', b, 'MK-S2', 60, 0);
  const c = await startCC('C5-daemon', 'SLOW10 MK-S3'); await sleep(8000);
  proxyOff(); await stopDaemon('SIGTERM'); const u5b = await startDaemon('c5b', TREE); proxyOn();
  out(`  daemon restarted mid-turn (ready=${u5b.ready})`);
  await watch('after the daemon restart', c, 'MK-S3', 60, 0);
  proxyOff();
}

// ================= c8: ROW 8, Claude Code half: a ferret started BEFORE the swap (old build), in the middle of a turn, then the daemon is swapped for the joined build
if (ROWS.includes('c8')) {
  out('\n=== ROW 8 (Claude Code): a ferret started on the OLD build, mid-turn, then the daemon is swapped to the new build');
  const NEW = process.env.UT_CBIN as string; const OLD = process.env.UT_CBIN_RED as string;
  out('  old build ' + OLD.split('/').pop()?.slice(0, 12) + '  ->  new build ' + NEW.split('/').pop()?.slice(0, 12));
  await stopDaemon('SIGTERM'); process.env.UT_CBIN = OLD;
  const upO = await startDaemon('c8old', TREE); proxyOn(); await sleep(14000);
  const homeIn = (id: string): string => (envOfFerret(id)?.FY_HOME !== undefined ? 'FY_HOME is in its environment' : 'FY_HOME NOT in its environment');
  const mainAsked = (mk: string): number => reqs.filter(r => r.stream && !r.nested && r.k === 0 && r.prompt.includes(mk)).length;
  const cnt = (id: string, mk: string): number => countIn(transcriptOf(id), `REPLY(${mk})`);
  const idle = await startCC('C8-idle', 'MK-I1 hi'); const okI = await waitReply(idle, 'MK-I1', 60);
  const mid = await startCC('C8-mid', 'SLOW10 MK-M1'); await sleep(9000);
  out(`  OLD daemon ready=${upO.ready}: idle ferret ${idle} replied=${okI}; mid ferret ${mid} state=${(await record(mid)).state}; ${homeIn(mid)}; reports for mid so far: ${kinds(mid)}`);
  proxyOff(); const t0 = Date.now();
  await stopDaemon('SIGTERM'); process.env.UT_CBIN = NEW;
  const upN = await startDaemon('c8new', TREE); proxyOn();
  out(`  SWAPPED: new daemon ready=${upN.ready} after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const tl: string[] = [];
  for (let t = 0; t <= 90; t += 3) { const st = (await record(mid)).state; const done = cnt(mid, 'MK-M1') > 0; tl.push(`${t}s ${st}${done ? '+reply' : ''}`); if (done) break; await sleep(3000); }
  out('  mid-turn ferret after the swap: ' + tl.join(' | '));
  await sleep(4000);
  out(`  mid ferret: reply count for MK-M1 = ${cnt(mid, 'MK-M1')} (1 = once); main model requests for MK-M1: ${mainAsked('MK-M1')}; reports seen for it: ${kinds(mid)} (expected none: launched without FY_HOME)`);
  for (const [name, id, mk] of [['mid', mid, 'MK-M2'], ['idle', idle, 'MK-I2']] as const) {
    out('  ' + send(id, `${mk} after swap, no restart`)); const ok = await waitReply(id, mk, 70);
    out(`  send to ${name} after the swap: reply ${ok}; reply count ${cnt(id, mk)}; main requests ${mainAsked(mk)}; state ${(await record(id)).state}; reports ${kinds(id)}`);
  }
  const h1 = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'cc-env', name: 'C8-helper', prompt: 'MK-H1 hi', parent: idle });
  out(`  helper started by the NEW daemon under the old idle ferret -> HTTP ${h1.status}`);
  if (h1.status < 300) { const hid = String(h1.json?.id); const okH = await waitReply(hid, 'MK-H1', 70); await sleep(4000); out(`  helper ${hid}: reply ${okH}; reply count ${cnt(hid, 'MK-H1')}; main requests ${mainAsked('MK-H1')}; ${homeIn(hid)}; reports ${kinds(hid)}`); }
  const rs = fy(TREE, ['restart', mid]); out(`  Restart CLI on the mid ferret -> exit ${rs.code}: ${(rs.out + rs.err).replace(/\s+/g, ' ').slice(0, 160)}`);
  await sleep(24000);
  out(`  after Restart CLI: ${homeIn(mid)}; state ${(await record(mid)).state}`);
  out('  ' + send(mid, 'MK-M3 after restart')); const ok3 = await waitReply(mid, 'MK-M3', 70); await sleep(5000);
  out(`  message after Restart CLI: reply ${ok3}; reply count ${cnt(mid, 'MK-M3')}; main requests ${mainAsked('MK-M3')}; reports for it: ${kinds(mid)}`);
  proxyOff();
}

// UT_SIGSTOP=1: phase C is a literal SIGSTOP of this run's own daemon (pid from its own daemon.pid, checked to be a fyd) instead of the silent look-through
const SIGSTOPMODE = process.env.UT_SIGSTOP === '1';
let stoppedPid = 0;
const muteOn = (): void => { if (!SIGSTOPMODE) { proxy?.mute(true); return; } proxyOff(); const pid = Number(readFileSync(join(process.env.UT_ROOT ?? '.', 'daemon.pid'), 'utf8').trim()); if (/fyd/.test(readFileSync(`/proc/${pid}/cmdline`, 'utf8'))) { process.kill(pid, 'SIGSTOP'); stoppedPid = pid; out(`  C  literal SIGSTOP sent to my own daemon pid ${pid}`); } };
const muteOff = (): void => { if (!SIGSTOPMODE) { proxy?.mute(false); return; } if (stoppedPid > 0) { process.kill(stoppedPid, 'SIGCONT'); out(`  C  SIGCONT sent to pid ${stoppedPid}`); stoppedPid = 0; } proxyOn(); };
process.on('exit', () => { if (stoppedPid > 0) { try { process.kill(stoppedPid, 'SIGCONT'); } catch { /* gone */ } } });
// ================= c9: ROW 9, Claude Code half: the daemon is AWAY (stopped 62 s; then there but silent 62 s) while a ferret ends turns, compacts and asks a permission
if (ROWS.includes('c9')) {
  out('\n=== ROW 9 (Claude Code): the daemon is AWAY while a Claude Code ferret ends turns, compacts, asks a permission');
  const PANE_ERR = /hook[^\n]{0,60}(fail|error|timed)|ECONN|connection refused|daemon|fyd|timed out/i;
  const errText = (): string => { const t = shot(paneOf(id)).split('\n').slice(-12).join('\n'); const m = PANE_ERR.exec(t); return m === null ? 'false' : 'TRUE (matched "' + m[0] + '" in: ' + t.split('\n').find(l => PANE_ERR.test(l))?.replace(/\s+/g, ' ').slice(0, 120) + ')'; };
  await stopDaemon('SIGTERM');
  const up9 = await startDaemon('c9', TREE); proxyOn();
  out(`  daemon started (ready=${up9.ready}); look-through ON`);
  await setHarness('auto');
  mkdirSync(join(PROJ, '.claude'), { recursive: true });
  writeFileSync(join(PROJ, '.claude', 'settings.json'), JSON.stringify({ permissions: { ask: ['Bash(echo *)'] } }));
  await sleep(14000);
  const id = await startCC('C9', 'MK-C0 hi'); out(`  ferret ${id}; first reply ${await waitReply(id, 'MK-C0', 60)}`); await sleep(5000);
  const turn = async (tag: string): Promise<number> => { const t = Date.now(); await typePane(id, `MK-${tag} hi`); for (let i = 0; i < 300; i++) { if (shot(paneOf(id)).includes(`REPLY(MK-${tag})`)) break; await sleep(200); } return (Date.now() - t) / 1000; };
  const compact = async (): Promise<number> => { const n = reqs.filter(r => r.kind === 'compact').length; const t = Date.now(); await typePane(id, '/compact'); for (let i = 0; i < 300; i++) { if (reqs.filter(r => r.kind === 'compact').length > n) break; await sleep(200); } await sleep(3000); return (Date.now() - t) / 1000; };
  const ask = async (tag: string): Promise<string> => {
    const marker = join(process.env.UT_ROOT ?? '.', `marker-${tag}`); const runs = (): number => (existsSync(marker) ? readFileSync(marker, 'utf8').split('\n').filter(l => l !== '').length : 0);
    await typePane(id, `PERM ${tag} MK-${tag}`); let qAt = -1; const t = Date.now();
    for (let i = 0; i < 100; i++) { if (/Do you want to|proceed\?|1\. Yes|Yes, and/i.test(shot(paneOf(id)))) { qAt = Math.round((Date.now() - t) / 100) / 10; break; } await sleep(200); }
    const stood = qAt >= 0; if (stood) { await sleep(3000); keyPane(id, 'Enter'); await sleep(8000); }
    return `question in the pane at ${qAt} s (-1 never); command ran ${runs()} time(s) after Enter (expect 1)`;
  };
  const stats = (a: number[]): string => `${a.map(x => x.toFixed(1)).join('/')} (mean ${(a.reduce((s, x) => s + x, 0) / Math.max(1, a.length)).toFixed(1)})`;
  const tail = (): string => shot(paneOf(id)).split('\n').slice(-6).join(' / ').replace(/\s+/g, ' ').slice(0, 300);
  const A: number[] = []; for (let i = 0; i < 4; i++) A.push(await turn(`A${i}`));
  const cA = await compact(); await sleep(4000);
  out(`  A  daemon UP: 4 turns seconds ${stats(A)}; compaction ${cA.toFixed(1)} s; pane error text ${errText()}; reports ${kinds(id)}; ${await ask('c9a')}`);
  proxyOff(); await stopDaemon('SIGTERM'); const t1 = Date.now();
  out(`  B  daemon STOPPED at ${new Date().toISOString().slice(11, 19)} UTC`);
  const B: number[] = []; for (let i = 0; i < 4; i++) B.push(await turn(`B${i}`));
  const cB = await compact();
  out(`  B  stopped: 4 turns seconds ${stats(B)}; compaction ${cB.toFixed(1)} s; pane error text ${errText()}; pane alive ${/\u276f|>/.test(shot(paneOf(id)))}; permission: ${await ask('c9b')}`);
  while (Date.now() - t1 < 62000) await sleep(500);
  out(`  B  after 62 s stopped: pane error text ${errText()}; tail: ${tail()}`);
  const up10 = await startDaemon('c9b', TREE); proxyOn(); await sleep(8000);
  out(`  B  daemon back (ready=${up10.ready}); ferret state ${(await record(id)).state}`);
  muteOn(); const t2 = Date.now();
  const C: number[] = []; for (let i = 0; i < 4; i++) C.push(await turn(`C${i}`));
  const cC = await compact();
  out(`  C  daemon SILENT (listens, never answers): 4 turns seconds ${stats(C)}; compaction ${cC.toFixed(1)} s; reports seen (no answer) ${(proxy?.seen ?? []).filter(s => s.muted).map(s => `${s.kind}:${s.status ?? 'no-answer'}`).join(', ') || 'none'}; pane error text ${errText()}; permission: ${await ask('c9c')}`);
  while (Date.now() - t2 < 62000) await sleep(500);
  muteOff();
  out(`  C  after 62 s silent: pane error text ${errText()}; tail: ${tail()}`);
  const D: number[] = []; for (let i = 0; i < 3; i++) D.push(await turn(`D${i}`)); await sleep(4000);
  out(`  D  daemon answering again: 3 turns seconds ${stats(D)}; reports since the unmute ${(proxy?.seen ?? []).filter(s => !s.muted).map(s => `${s.kind}:${s.status}`).join(', ') || 'none'}`);
  proxyOff(); await setHarness('skip');
}

out('\nRP-CC DONE');
server.stop(true);
proxyOff();
await stopDaemon('SIGTERM').catch(() => undefined);
void USER_HOME; void writeFileSync; void mkdirSync; void secret;
process.exit(0);
