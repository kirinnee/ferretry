/**
 * u.ts — the owner's UPDATE WALK (TRAIN-A U1/U2): a home of his shape on the OLD build, then the daemon swapped to the HEAD build on the SAME folder (U1),
 * then back to the OLD build (U2). Real Claude Code 2.1.353 and real Codex 0.170.0 at made-up model servers, no login of a person, relay off.
 * Home: two runtimes (Claude Code, Codex), Work + Agenda on, 3 quiet Claude ferrets + 1 quiet Codex ferret, one Claude ferret and one Codex ferret in the MIDDLE of a turn,
 * one open agenda ask, 3 messages queued behind the busy Claude ferret. Every prompt carries a mark MK-<name>: "each message once" = the model was asked for it once
 * and its reply stands once in the ferret's transcript. UT_CBIN_OLD / UT_CBIN_NEW = the two compiled builds (folders with fy and fyd).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { BIN, HOME, PROJ, USER_HOME, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const TREE = process.env.UT_TREE_KEY ?? 'f5-base';
const WALK = process.env.UT_WALK ?? 'b'; // a = his home today (2 runtimes, no ferret), then one new ferret of each program; b = ferrets mid-turn, an ask raised by a ferret, queued messages
const OLD = process.env.UT_CBIN_OLD as string;
const NEW = process.env.UT_CBIN_NEW as string;
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const codexBinary = process.env.CODEX_SIT_BINARY ?? join(process.env.HOME ?? '', '.cache/ferretry/codex/0.170.0/codex');
const out = (line = ''): void => console.log(line);
const KEY = `made-up-key-${crypto.randomUUID()}`;
const sbuild = (c: string): string => `${c.split('/').pop()?.slice(0, 12)} (${(readFileSync(join(c, 'BUILT-FROM-SHA'), 'utf8').trim()).slice(0, 10)})`;

// ---- made-up model servers; `asked` = how many model requests began with each mark (a new prompt, not a tool round)
const asked = new Map<string, number>();
const mcpRes = new Map<string, string>();
const mcpNames = new Set<string>();
const note = (text: string, first: boolean): void => { if (!first) return; for (const m of text.match(/MK-\w+|Alpha/g) ?? []) asked.set(m, (asked.get(m) ?? 0) + 1); };
const flat = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (b?.type === 'text' ? String(b.text) : '')).join('\n') : '');
const hasTR = (c: unknown): boolean => Array.isArray(c) && c.some(b => b?.type === 'tool_result');
const sse = (events: [string, unknown][]): Response => new Response(events.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
const claudeSrv = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text); } catch { return {}; } })() as { stream?: boolean; model?: string; messages?: { role?: string; content?: unknown }[]; tools?: { name?: string }[] };
    for (const tl of body.tools ?? []) if (tl.name) mcpNames.add(tl.name);
    const msgs = body.messages ?? [];
    const message = { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json({ ...message, content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' });
    let lastPrompt = -1;
    msgs.forEach((m, i) => { if (m.role === 'user' && !hasTR(m.content) && flat(m.content).trim() !== '') lastPrompt = i; });
    let k = 0;
    msgs.forEach((m, i) => { if (i > lastPrompt && m.role === 'user' && hasTR(m.content)) k++; });
    let prompt = lastPrompt >= 0 ? flat(msgs[lastPrompt]?.content) : '';
    const fileM = /(\/\S*turns\/turn-\d+\.md)/.exec(prompt);
    if (fileM !== null) { try { prompt += ' ' + readFileSync(fileM[1] as string, 'utf8'); } catch { /* none */ } }
    if (/summary of the conversation/i.test(flat(msgs[msgs.length - 1]?.content))) return sse([['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }], ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '<summary>S</summary>' } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }], ['message_stop', { type: 'message_stop' }]]);
    note(prompt, k === 0);
    const slow = /SLOW(\d+)/.exec(prompt);
    const tm = /TOOL (\w+)/.exec(prompt);
    const command = /SIG/.test(prompt) && k === 0 ? `timeout 25 fy signal done > ${process.env.UT_ROOT}/sigdone.txt 2>&1; echo rc=$? >> ${process.env.UT_ROOT}/sigdone.txt` : tm !== null && k === 0 ? `echo ran >> ${process.env.UT_ROOT}/tool-${tm[1]}` : /ASK/.test(prompt) && k === 0 ? 'fy agenda add "MK-ask which one do you want" --kind choice --option Alpha --option Beta --title "Walk question" --premise "the walk needs one answer" --context "made-up test question" 2>&1 | head -3; echo asked' : slow !== null && k < Number(slow[1]) ? 'sleep 4' : '';
    const mm = /MCP (\w+) (\w+)/.exec(prompt);
    if (mm !== null && k >= 1) { const lm = msgs[msgs.length - 1]; const blocks = Array.isArray(lm?.content) ? (lm?.content as { type?: string; content?: unknown }[]) : []; const tr = blocks.find(b => b.type === 'tool_result'); mcpRes.set(mm[1] as string, (typeof tr?.content === 'string' ? tr.content : JSON.stringify(tr?.content ?? '')).replace(/\s+/g, ' ').slice(0, 300)); }
    const mcpName = mm === null ? '' : ([...mcpNames].find(x => x === mm[2] || x.endsWith('__' + mm[2])) ?? 'mcp__ferretry__' + mm[2]);
    const mcpUse = mm !== null && k === 0;
    const mk = /MK-\w+/.exec(prompt)?.[0] ?? 'none';
    const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }]];
    if (mcpUse) ev.push(['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${Date.now()}_m`, name: mcpName, input: {} } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } }]);
    else if (command !== '') ev.push(['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${Date.now()}_${k}`, name: 'Bash', input: {} } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'wait' }) } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } }]);
    else ev.push(['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `REPLY(${mk})` } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }]);
    ev.push(['message_stop', { type: 'message_stop' }]);
    return sse(ev);
  },
});
const sseE = (e: Record<string, unknown>): Uint8Array => new TextEncoder().encode(`event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`);
let nCodex = 0;
const cxTools = new Set<string>();
const codexSrv = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    if (request.method !== 'POST') return new Response('{}', { headers: { 'content-type': 'application/json' } });
    const body = (await request.json().catch(() => ({}))) as { input?: { role?: string; type?: string; content?: { text?: string }[] | string }[]; tools?: { name?: string }[] };
    for (const tl of body.tools ?? []) if (tl.name) cxTools.add(tl.name);
    for (const nm of JSON.stringify(body.tools ?? []).match(/"name":"[^"]+"/g) ?? []) cxTools.add(nm.slice(8, -1));
    const inputs = body.input ?? [];
    const n = ++nCodex;
    const users = inputs.filter(i => i.role === 'user').map(i => (typeof i.content === 'string' ? i.content : (i.content ?? []).map(c => c.text ?? '').join(' ')));
    let last = users[users.length - 1] ?? '';
    const fileM = /(\/\S*turns\/turn-\d+\.md)/.exec(last);
    if (fileM !== null) { try { last += ' ' + readFileSync(fileM[1] as string, 'utf8'); } catch { /* none */ } }
    note(last, !inputs.some(i => i.type === 'function_call_output'));
    const slow = /SLOW(\d+)/.exec(last);
    if (slow !== null) await sleep(Number(slow[1]) * 1000);
    const mk = /MK-\w+/.exec(last)?.[0] ?? 'none';
    const lastIn = inputs[inputs.length - 1];
    const tmx = /TOOL (\w+)/.exec(last);
    const wantTool = tmx !== null && lastIn?.type !== 'function_call_output';
    const mmx = /MCP (\w+) (\w+)/.exec(last);
    if (mmx !== null && lastIn?.type === 'function_call_output') mcpRes.set(mmx[1] as string, JSON.stringify((lastIn as { output?: unknown }).output ?? '').replace(/\s+/g, ' ').slice(0, 300));
    const wantMcp = mmx !== null && lastIn?.type !== 'function_call_output';
    const mcpCx = mmx === null ? '' : ([...cxTools].find(x => x === mmx[2] || x.endsWith('__' + mmx[2]) || x.endsWith(mmx[2] as string)) ?? 'mcp__ferretry__' + mmx[2]);
    const toolName = [...cxTools].find(x => /^shell$|shell_command|exec_command/.test(x)) ?? 'exec_command';
    const toolCmd = `echo ran >> ${process.env.UT_ROOT}/tool-${tmx?.[1] ?? 'x'}`;
    const item = wantMcp ? { type: 'function_call', id: `fc-${n}`, call_id: `call-${n}`, name: mcpCx, ...(([...cxTools].find(x => /^mcp__/.test(x) && !x.includes('terminal') && !x.includes('browser')) ?? '') !== '' ? { namespace: [...cxTools].find(x => /^mcp__/.test(x) && !x.includes('terminal') && !x.includes('browser')) } : {}), arguments: '{}', status: 'completed' } : wantTool ? { type: 'function_call', id: `fc-${n}`, call_id: `call-${n}`, name: toolName, arguments: JSON.stringify(toolName === 'exec_command' ? { cmd: toolCmd } : { command: ['bash', '-lc', toolCmd] }), status: 'completed' } : { type: 'message', id: `msg-${n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: /summar|compact/i.test(last) ? 'S' : `REPLY(${mk})`, annotations: [] }] };
    const response = { id: `response-${n}`, object: 'response', created_at: 1, model: 'fake-model', status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } };
    return new Response(new ReadableStream({ start(c) { c.enqueue(sseE({ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } })); c.enqueue(sseE({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', ...(item.type === 'message' ? { content: [] } : {}) } })); if (item.type === 'message') c.enqueue(sseE({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: (item as { content: { text: string }[] }).content[0]?.text })); c.enqueue(sseE({ type: 'response.output_item.done', output_index: 0, item })); c.enqueue(sseE({ type: 'response.completed', response })); c.close(); } }), { headers: { 'content-type': 'text/event-stream' } });
  },
});
say(`made-up servers: claude :${claudeSrv.port}, codex :${codexSrv.port}`);

// ---- the world
prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
symlinkSync(ccBin, join(BIN, 'claude'));
const relink = (cb: string): void => { rmSync(join(BIN, 'fy'), { force: true }); symlinkSync(join(cb, 'fy'), join(BIN, 'fy')); };
relink(OLD);
const bash = Bun.which('bash');
if (bash !== null && !existsSync(join(BIN, 'sh'))) symlinkSync(bash, join(BIN, 'sh'));
const codexHome = join(USER_HOME, '.codex');
mkdirSync(codexHome, { recursive: true, mode: 0o700 });
writeFileSync(join(codexHome, 'config.toml'), `model = "fake-model"\nmodel_provider = "fake"\ncheck_for_update_on_startup = false\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${codexSrv.port}/v1"\nwire_api = "responses"\n[analytics]\nenabled = false\n[features]\nplugins = false\napps = false\nresponses_websockets = false\nresponses_websockets_v2 = false\n[tui]\nscreen_reader_detection_done = true\n[projects.${JSON.stringify(PROJ)}]\ntrust_level = "trusted"\n`);
writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-not-a-real-key' }), { mode: 0o600 });
if (!existsSync(join(BIN, 'codex'))) symlinkSync(codexBinary, join(BIN, 'codex'));

out(`##### U-WALK old=${sbuild(OLD)} new=${sbuild(NEW)}; Claude Code ${Bun.spawnSync([join(BIN, 'claude'), '--version'], { stdout: 'pipe' }).stdout.toString().trim()}; made-up models, no login of a person`);
process.env.UT_CBIN = OLD;
let up = await startDaemon('u-old', TREE);
if (!up.ready) { out('OLD DAEMON DID NOT START'); process.exit(2); }
out(`secret ${fy(TREE, ['secret', 'set', 'CC_MADE_UP_KEY'], KEY).code}; claude runtime ${fy(TREE, ['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']).code}; codex runtime ${fy(TREE, ['runtime', 'link', 'codex', '--yes', '--name', 'cx-host']).code}`);
const lg = fy(TREE, ['login', 'add', 'claude-code', '--id', 'cc-env', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:CC_MADE_UP_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${claudeSrv.port}`]);
out(`login cc-env ${lg.code}`);
await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
const pl = fy(TREE, ['plugin', 'ls']);
const names = (pl.out.match(/\b(agenda|board|work)\b/gi) ?? []).map(s => s.toLowerCase());
out(`plugins before: ${[...new Set(names)].join(',') || '(none matched)'}; ${pl.out.replace(/\s+/g, ' ').slice(0, 260)}`);
for (const nm of ['board', 'work', 'agenda']) { const r = fy(TREE, ['plugin', 'on', nm, '--no-restart']); out(`plugin on ${nm}: ${r.code} ${(r.out + r.err).replace(/\s+/g, ' ').slice(0, 90)}`); }
await stopDaemon('SIGTERM');
up = await startDaemon('u-old2', TREE);
out(`runtimes: ${fy(TREE, ['runtime', 'ls']).out.replace(/\s+/g, ' ').slice(0, 260)}`);
await sleep(14_000);

const start = async (harness: 'claude-code' | 'codex', name: string, prompt: string): Promise<string> => {
  const t0s = Date.now();
  for (let i = 0; i < 20; i++) {
    const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime: harness === 'codex' ? 'cx-host' : 'cc-env', name, prompt });
    if (r.status < 300) { if (i > 0) out(`  start ${name} accepted after ${i} refusal(s), ${((Date.now() - t0s) / 1000).toFixed(0)} s`); return String(r.json?.id ?? ''); }
    if (i === 0 || i === 19) out(`  start ${name} refused (try ${i + 1}): ${r.status} ${r.text.slice(0, 200)}`);
    await sleep(6000);
  }
  return '';
};
const transcript = (id: string): string => fy(TREE, ['transcript', id, '--json', '--limit', '200']).out;
const count = (s: string, needle: string): number => s.split(needle).length - 1;

// ---- the home, on the OLD build
const ferrets: Record<string, string> = {};
if (WALK === 'b') {
for (const [name, h, mk] of [['c1', 'claude-code', 'MK-c1'], ['c2', 'claude-code', 'MK-c2'], ['c3', 'claude-code', 'MK-c3'], ['x1', 'codex', 'MK-x1']] as const) ferrets[name] = await start(h, name, `${mk} hello`);
for (let i = 0; i < 60; i++) { if (['c1', 'c2', 'c3', 'x1'].every(n => transcript(ferrets[n] as string).includes(`REPLY(MK-${n})`))) break; await sleep(2000); }
ferrets.m1 = await start('claude-code', 'm1-mid', 'MK-m1 ASK SLOW30');
ferrets.m2 = await start('codex', 'm2-mid', 'MK-m2 SLOW75');
await sleep(12_000);
for (const q of ['MK-q1', 'MK-q2', 'MK-q3']) { const s = fy(TREE, ['send', ferrets.m1 as string, `${q} queued while busy`]); out(`queued ${q}: send -> ${s.code} ${(s.out + s.err).replace(/\s+/g, ' ').slice(0, 80)}`); await sleep(500); }
}

// tmux servers of THIS run (command line names the run's socket); said at every phase so 'one tmux server over the update' is a count, not a guess
const tmuxServers = (): string => {
  const found: string[] = [];
  for (const d of readdirSync('/proc')) {
    if (!/^[0-9]+$/.test(d)) continue;
    let cmd = '';
    try { cmd = readFileSync('/proc/' + d + '/cmdline', 'utf8').replace(/\0/g, ' '); } catch { continue; }
    if (cmd.startsWith('tmux ') && cmd.includes('-S ' + (process.env.UT_ROOT as string)) && cmd.includes('start-server')) found.push(d + '(' + readFileSync('/proc/' + d + '/stat', 'utf8').split(' ')[21] + ')');
  }
  return found.length + ' tmux server(s) of this run: ' + (found.join(' ') || '-') + ' [pid(start tick)]';
};
const dumpState = async (label: string): Promise<void> => {
  const names = (s: string): string => s.split('\n').map(l => l.trim().split(/\s+/)[0] ?? '').filter(x => x !== '' && !/^(ID|NAME|TEAMMATE)$/.test(x)).join(',');
  const files: string[] = [];
  const walkDir = (d: string, depth: number): void => { if (depth > 3 || !existsSync(d)) return; for (const f of readdirSync(d)) { const p = join(d, f); const st = statSync(p); if (st.isDirectory()) walkDir(p, depth + 1); else files.push(p.slice(join(HOME, 'config').length + 1) + ':' + new Bun.CryptoHasher('sha256').update(readFileSync(p)).digest('hex').slice(0, 6)); } };
  walkDir(join(HOME, 'config'), 0);
  out('\n##### STATE ' + label);
  out('  config files (name:hash6): ' + files.sort().join(' '));
  // runtime ids and home folders: every file under fleet/ and runtimes/ (names + hash6), so a lost or re-made folder shows up as a different digest
  for (const top of ['fleet', 'runtimes', 'state/runtimes']) {
    const root = join(HOME, top);
    if (!existsSync(root)) { out('  home folders ' + top + ': (absent)'); continue; }
    const rows: string[] = [];
    const ids: string[] = [];
    const wd = (d: string, depth: number): void => {
      if (depth > 5) return;
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        let st; try { st = statSync(p); } catch { continue; }
        if (st.isDirectory()) { if (depth === 0 || (depth === 1 && top === 'fleet')) ids.push(p.slice(root.length + 1)); wd(p, depth + 1); continue; }
        if (/(\.log|\.jsonl|\.lock|\.sock|cache|\/tmp)/.test(p) || st.size > 5_000_000) continue;
        const raw = /manifest\.json$/.test(p) ? readFileSync(p, 'utf8').replace(/"generatedAt": "[^"]*",?/, '') : readFileSync(p);
        rows.push(p.slice(root.length + 1) + ':' + createHash('sha256').update(raw).digest('hex').slice(0, 6));
      }
    };
    wd(root, 0);
    const mid = rows.filter(r => /(manifest|ids)\.json:/.test(r));
    out('  home folders ' + top + ': ' + rows.length + ' files, folders ' + ids.sort().join(',') + ', digest ' + createHash('sha256').update(rows.sort().join('\n')).digest('hex').slice(0, 12) + (mid.length > 0 ? ', manifest(without generatedAt)/ids: ' + mid.join(' ') : '') + ' | ALL: ' + rows.join(' '));
  }
  out('  logins: ' + names(fy(TREE, ['login', 'ls']).out) + ' | runtimes: ' + names(fy(TREE, ['runtime', 'ls']).out));
  const tp = fy(TREE, ['topic', 'ls']);
  out('  topics (fy topic ls exit ' + tp.code + '): ' + (tp.out + tp.err).replace(/\s+/g, ' ').slice(0, 160));
  out('  ferrets (name state): ' + fy(TREE, ['ps']).out.split('\n').slice(1).map(l => l.trim().split(/\s+/)).filter(a => a.length > 2).map(a => (a[0] ?? '') + ':' + (a[2] ?? '')).join(' '));
  out('  agenda open: ' + fy(TREE, ['agenda', 'open']).out.replace(/\s+/g, ' ').slice(0, 140));
  out('  ' + tmuxServers());
  for (const [nm, id] of Object.entries(ferrets)) {
    const r = await call('GET', '/v1/ferrets/' + id);
    const hits = (JSON.stringify(r.json ?? {}).match(/"[^"]*(restart|stale|contract|newer|older)[^"]*":("[^"]*"|true|false|\{[^}]*\})/gi) ?? []).slice(0, 4);
    if (hits.length > 0) out('  ' + nm + ' record says: ' + hits.join(' ').slice(0, 300));
  }
  const dr = fy(TREE, ['doctor']);
  out('  doctor exit ' + dr.code + ' warn/fail lines: ' + (dr.out + dr.err).split('\n').filter(l => /warn|fail|restart/i.test(l)).join(' | ').replace(/\s+/g, ' ').slice(0, 500));
};
const snap = async (label: string): Promise<void> => {
  const l = await call('GET', '/v1/ferrets');
  const arr = (Array.isArray(l.json) ? l.json : (l.json?.ferrets ?? [])) as Record<string, unknown>[];
  out(`\n--- ${label}: ${arr.length} ferrets in the list: ${arr.map(f => `${String(f.name)}[${String(f.state)}]`).join(' ')}`);
  for (const [name, id] of Object.entries(ferrets)) {
    const t = transcript(id);
    const marks = [...new Set(t.match(/MK-\w+/g) ?? [])];
    out(`  ${name} ${id.slice(-8)}: transcript ${t.length} chars; replies ${marks.map(m => `${m}:${count(t, `REPLY(${m})`)}`).join(' ') || '(none)'}`);
  }
  out(`  model asked per mark: ${[...asked.entries()].map(([k, v]) => `${k}:${v}`).join(' ')}`);
  const ag = fy(TREE, ['agenda', 'open']);
  out(`  agenda open: exit ${ag.code}: ${(ag.out + ag.err).replace(/\s+/g, ' ').slice(0, 200)}`);
  const dr = fy(TREE, ['doctor']);
  out(`  fy doctor: exit ${dr.code}: ${(dr.out + dr.err).replace(/\s+/g, ' ').slice(0, 1200)}`);
};

const mcpStep = async (label: string): Promise<void> => {
  for (const [who, tool] of [['c1', 'terminal_list'], ['c1', 'browser_tabs'], ['x1', 'terminal_list'], ['x1', 'browser_tabs']] as const) {
    const tag = label + who + tool.slice(0, 3);
    fy(TREE, ['send', ferrets[who] as string, 'MK-' + tag + ' MCP ' + tag + ' ' + tool]);
  }
  await sleep(45_000);
  for (const [who, tool] of [['c1', 'terminal_list'], ['c1', 'browser_tabs'], ['x1', 'terminal_list'], ['x1', 'browser_tabs']] as const) {
    const tag = label + who + tool.slice(0, 3);
    out('  [MCP ' + label + '] ' + who + ' calls ' + tool + ' as a TOOL: result "' + (mcpRes.get(tag) ?? '(no tool result seen by the model server)').slice(0, 220) + '"; mentions Restart CLI: ' + /Restart CLI/i.test(mcpRes.get(tag) ?? ''));
  }
  out('  tool names the programs see: ' + [...new Set([...mcpNames, ...cxTools].filter(x => /ferretry|terminal_|browser_tabs|browser_list/.test(x)))].slice(0, 14).join(', '));
};
const shellStep = async (label: string): Promise<void> => {
  out('  [shell ' + label + '] fy agenda add in a ferret shell and fy signal done are in the earlier ASK row; here: fy ps from c1 pane via the model');
};
void shellStep;
await snap('BEFORE the swap (old build, mid-turn ferrets still working)');
if (process.env.UT_C === '1') await dumpState('BEFORE the swap');
if (process.env.UT_MCP === '1') { out('\n=== MCP TOOLS BEFORE the swap'); await mcpStep('a'); }

// ---- U1: swap to the head build, same folder
const t0 = Date.now();
await stopDaemon('SIGTERM');
process.env.UT_CBIN = NEW;
relink(NEW);
up = await startDaemon('u-new', TREE);
out(`\n=== U1 SWAP old -> new: new daemon ready=${up.ready} after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (process.env.UT_REFUSE === '1') {
  const tReady = Date.now();
  let first = -1; const tries: string[] = [];
  for (let i = 0; i < 40; i++) {
    const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'cc-env', name: 'refuse-' + i, prompt: 'MK-rf' + i + ' hello' });
    const s = ((Date.now() - tReady) / 1000).toFixed(1);
    tries.push(s + 's:' + r.status);
    if (r.status < 300) { first = Number(s); break; }
    if (i === 0) out('  first refusal text: ' + r.text.slice(0, 200));
    await sleep(5000);
  }
  out('\n=== REFUSE-TIMING: daemon ready -> Claude Code start (auto, cc-env) every 5 s; tries ' + tries.join(' ') + '; first yes after ' + (first < 0 ? 'NEVER (200 s)' : first + ' s'));
  const codexTry = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'codex', mode: 'auto', runtime: 'cx-host', name: 'refuse-codex', prompt: 'MK-rfx hello' });
  out('  a Codex start right after: ' + codexTry.status);
  out('U DONE'); claudeSrv.stop(true); codexSrv.stop(true); await stopDaemon('SIGTERM').catch(() => undefined); process.exit(0);
}
await sleep(10_000);
await snap('right after the swap');
if (process.env.UT_C === '1') await dumpState('right after the swap (new build, no restart yet)');
if (process.env.UT_VOICE === '1') {
  const vf = join(HOME, 'config', 'voice.yaml');
  mkdirSync(join(HOME, 'config'), { recursive: true });
  writeFileSync(vf, 'keywordSpotter: false\ncontextTerms: false\nsendShortWords: true\n');
  await sleep(12_000);
  const chk = fy(TREE, ['config', 'check']);
  const dr = fy(TREE, ['doctor']);
  out('\n=== VOICE TRAP, step 1 (on the NEW build): voice.yaml written with keywordSpotter:false contextTerms:false sendShortWords:true (made-up values)');
  out('  fy config check -> exit ' + chk.code + ': ' + (chk.out + chk.err).replace(/\s+/g, ' ').slice(0, 500));
  out('  doctor lines naming voice/config: ' + (dr.out + dr.err).split('\n').filter(l => /voice|config|held|refus/i.test(l)).join(' | ').replace(/\s+/g, ' ').slice(0, 500));
  const rd = fy(TREE, ['config', 'show', 'voice.yaml']);
  out('  fy config read voice -> ' + rd.code + ': ' + (rd.out + rd.err).replace(/\s+/g, ' ').slice(0, 300));
}

for (let i = 0; i < (WALK === 'b' ? 80 : 0); i++) { const t = transcript(ferrets.m1 as string); if (['MK-m1', 'MK-q1', 'MK-q2', 'MK-q3'].every(m => t.includes(`REPLY(${m})`)) && transcript(ferrets.m2 as string).includes('REPLY(MK-m2)')) break; await sleep(4000); }
await snap('after the mid-turn ferrets and the 3 queued messages had time (new build)');
if (process.env.UT_SIG === '1') {
  out('\n=== fy signal done in the own shell of c3 (made on the OLD build, after the swap, NO restart)');
  const s3 = fy(TREE, ['send', ferrets.c3 as string, 'MK-sig SIG']);
  await sleep(45_000);
  const sf = join(process.env.UT_ROOT as string, 'sigdone.txt');
  out('  send ' + s3.code + '; the command wrote: ' + (existsSync(sf) ? readFileSync(sf, 'utf8').replace(/\s+/g, ' ').slice(0, 300) : '(no file: the command did not run)'));
  out('  ps line of c3: ' + fy(TREE, ['ps']).out.split('\n').filter(l => / c3 /.test(' ' + l)).join(' ').replace(/\s+/g, ' ').slice(0, 200));
  const rc3 = await call('GET', '/v1/ferrets/' + ferrets.c3);
  out('  record of c3: state ' + String((rc3.json as Record<string, unknown> | undefined)?.state) + '; ' + (JSON.stringify(rc3.json ?? {}).match(/"[^"]*(done|complete|signal)[^"]*":("[^"]*"|true|false|null|\d+)/gi) ?? []).slice(0, 6).join(' '));
  if (process.env.UT_SIGONLY === '1') { out('SIG DONE'); claudeSrv.stop(true); codexSrv.stop(true); await stopDaemon('SIGTERM').catch(() => undefined); process.exit(0); }
}
if (WALK === 'b' && process.env.UT_C === '1') {
  const open0c = fy(TREE, ['agenda', 'open']);
  const aidc = /\^[A-Z]\d+/.exec(open0c.out)?.[0] ?? '';
  out('\n=== C: open question before any restart: ' + open0c.out.replace(/\s+/g, ' ').slice(0, 160));
  const rst = fy(TREE, ['restart', ferrets.m1 as string]); out('  Restart CLI of the asking ferret m1: ' + rst.code + ' ' + (rst.out + rst.err).replace(/\s+/g, ' ').slice(0, 120));
  await sleep(30_000);
  const ab = asked.get('Alpha') ?? 0;
  const dnc = fy(TREE, ['agenda', 'done', aidc, '--session', ferrets.m1 as string, '--choice', 'Alpha']);
  out('  answer Alpha AFTER Restart CLI -> exit ' + dnc.code + ' ' + (dnc.out + dnc.err).replace(/\s+/g, ' ').slice(0, 140));
  await sleep(30_000);
  out('  model asked with the answer word Alpha: ' + ((asked.get('Alpha') ?? 0) - ab) + ' time(s) (exactly 1 wanted); m1 transcript has Alpha ' + (transcript(ferrets.m1 as string).split('Alpha').length - 1) + ' time(s); same conversation: replies MK-m1 ' + count(transcript(ferrets.m1 as string), 'REPLY(MK-m1)'));
  await dumpState('after Restart CLI + the answer');
}
if (WALK === 'b' && process.env.UT_C !== '1') {
  const open0 = fy(TREE, ['agenda', 'open']);
  const aid = /\^[A-Z]\d+/.exec(open0.out)?.[0] ?? /\b[A-Z]\d+\b/.exec(open0.out)?.[0] ?? '';
  out('\n=== OPEN ASK made on the OLD build, now on the NEW: agenda open = ' + (open0.out + open0.err).replace(/\s+/g, ' ').slice(0, 300) + ' | id ' + aid);
  const alphaBefore = asked.get('Alpha') ?? 0;
  const dn = fy(TREE, ['agenda', 'done', aid, '--session', ferrets.m1 as string, '--choice', 'Alpha']);
  out('  answer Alpha -> exit ' + dn.code + ' ' + (dn.out + dn.err).replace(/\s+/g, ' ').slice(0, 200));
  await sleep(30_000);
  out('  model asked with the answer word Alpha: ' + ((asked.get('Alpha') ?? 0) - alphaBefore) + ' time(s) (exactly 1 wanted); m1 transcript has Alpha ' + (transcript(ferrets.m1 as string).split('Alpha').length - 1) + ' time(s); agenda open after: ' + (fy(TREE, ['agenda', 'open']).out).replace(/\s+/g, ' ').slice(0, 120));
}
if (process.env.UT_MCP === '1') {
  out('\n=== MCP TOOLS AFTER the swap, NO restart'); await mcpStep('b');
  for (const who of ['c1', 'x1']) { const rr = fy(TREE, ['restart', ferrets[who] as string]); out('  [restart ' + who + '] ' + rr.code + ' ' + (rr.out + rr.err).replace(/\s+/g, ' ').slice(0, 100)); }
  await sleep(30_000);
  out('\n=== MCP TOOLS AFTER ONE Restart CLI'); await mcpStep('c');
}
if (process.env.UT_TOOLS === '1' && WALK === 'b') {
  const mark = (n: string): string => { try { return readFileSync(join(process.env.UT_ROOT as string, 'tool-' + n), 'utf8').trim() || '(empty)'; } catch { return '(no file: the command did not run)'; } };
  out('\n=== V1 TOOLS: a Claude ferret made BEFORE the swap asks its own shell to run a command (a tool call)');
  for (const who of ['c1', 'c2']) {
    const id = ferrets[who] as string;
    const s1 = fy(TREE, ['send', id, 'MK-t1' + who + ' TOOL a' + who]);
    await sleep(35_000);
    const tr1 = transcript(id);
    out('  [' + who + '] tool call BEFORE any restart: send ' + s1.code + '; marker ' + mark('a' + who) + '; transcript says Restart CLI: ' + /Restart CLI/i.test(tr1) + '; model asked MK-t1' + who + ': ' + (asked.get('MK-t1' + who) ?? 0));
    const rs = fy(TREE, ['restart', id]);
    out('  [' + who + '] fy restart -> ' + rs.code + ' ' + (rs.out + rs.err).replace(/\s+/g, ' ').slice(0, 120));
    await sleep(25_000);
    const s2 = fy(TREE, ['send', id, 'MK-t2' + who + ' TOOL b' + who]);
    await sleep(35_000);
    out('  [' + who + '] tool call AFTER ONE restart: send ' + s2.code + '; marker ' + mark('b' + who) + '; model asked MK-t2' + who + ': ' + (asked.get('MK-t2' + who) ?? 0) + '; state ' + fy(TREE, ['ps']).out.split('\n').filter(l => l.includes(who)).join(' ').replace(/\s+/g, ' ').slice(0, 100));
  }
}
if (process.env.UT_TOOLS === '1' && WALK === 'b') {
  const mk2 = (n: string): string => { try { return readFileSync(join(process.env.UT_ROOT as string, 'tool-' + n), 'utf8').trim() || '(empty)'; } catch { return '(no file: the command did not run)'; } };
  out('\n=== V1 TOOLS (Codex): a Codex ferret made BEFORE the swap makes a real tool call (a shell command)');
  const id = ferrets.x1 as string;
  const sa = fy(TREE, ['send', id, 'MK-t1x1 TOOL ax1']); await sleep(35_000);
  out('  [x1] tool call BEFORE any restart: send ' + sa.code + '; marker ' + mk2('ax1') + '; transcript says Restart CLI: ' + /Restart CLI/i.test(transcript(id)));
  const rx = fy(TREE, ['restart', id]); out('  [x1] fy restart -> ' + rx.code + ' ' + (rx.out + rx.err).replace(/\s+/g, ' ').slice(0, 120)); await sleep(25_000);
  const sb = fy(TREE, ['send', id, 'MK-t2x1 TOOL bx1']); await sleep(35_000);
  out('  [x1] tool call AFTER ONE restart: send ' + sb.code + '; marker ' + mk2('bx1'));
}
const newTwo = [await start('claude-code', 'n1', 'MK-n1 hello'), await start('codex', 'n2', 'MK-n2 hello')];
ferrets.n1 = newTwo[0] as string; ferrets.n2 = newTwo[1] as string;
await sleep(25_000);
await snap('new starts on the new build');

// ---- U2: way back to the old build
await stopDaemon('SIGTERM');
process.env.UT_CBIN = OLD;
relink(OLD);
up = await startDaemon('u-back', TREE);
out(`\n=== U2 WAY BACK new -> old: old daemon ready=${up.ready}`);
await sleep(10_000);
await snap('after the way back (old build reads the folder the new build wrote)');
if (process.env.UT_C === '1') await dumpState('after the WAY BACK to the old build');
if (process.env.UT_VOICE === '1') {
  const vf2 = join(HOME, 'config', 'voice.yaml');
  const dr2 = fy(TREE, ['doctor']);
  const chk2 = fy(TREE, ['config', 'check']);
  const rd2 = fy(TREE, ['config', 'show', 'voice.yaml']);
  const st2 = fy(TREE, ['config', 'status']);
  out('  fy config status on the old build -> ' + (st2.out + st2.err).replace(/\s+/g, ' ').slice(0, 500));
  out('  fy doctor full voice mentions: ' + ((dr2.out + dr2.err).match(/[^\n]*voice[^\n]*/gi) ?? ['(none)']).join(' | ').replace(/\s+/g, ' ').slice(0, 400));
  out('\n=== VOICE TRAP, step 2 (WAY BACK on the OLD build): file now: ' + (existsSync(vf2) ? readFileSync(vf2, 'utf8').replace(/\n/g, ' / ') : '(gone)'));
  out('  fy config check -> exit ' + chk2.code + ': ' + (chk2.out + chk2.err).replace(/\s+/g, ' ').slice(0, 600));
  out('  doctor (voice/config lines): ' + (dr2.out + dr2.err).split('\n').filter(l => /voice|config|held|refus|last good/i.test(l)).join(' | ').replace(/\s+/g, ' ').slice(0, 600));
  out('  fy config read voice -> ' + rd2.code + ': ' + (rd2.out + rd2.err).replace(/\s+/g, ' ').slice(0, 400));
}

ferrets.b1 = await start('claude-code', 'b1', 'MK-b1 hello');
ferrets.b2 = await start('codex', 'b2', 'MK-b2 hello');
await sleep(25_000);
await snap('starts on the old build after the way back');
out('\nU DONE');
claudeSrv.stop(true);
codexSrv.stop(true);
await stopDaemon('SIGTERM').catch(() => undefined);
process.exit(0);
