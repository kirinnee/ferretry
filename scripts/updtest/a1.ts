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
    const rzm = /RAISE (\w+)/.exec(prompt);
    const command = rzm !== null && k === 0 ? `{ command -v fy; fy agenda add "MK-in-${rzm[1]} please pick one" --kind reply --title "In shell ${rzm[1]}" --premise walk --context made-up; echo rc=$?; } > ${process.env.UT_ROOT}/raise-${rzm[1]}.txt 2>&1` : /SIG/.test(prompt) && k === 0 ? `timeout 25 fy signal done > ${process.env.UT_ROOT}/sigdone.txt 2>&1; echo rc=$? >> ${process.env.UT_ROOT}/sigdone.txt` : tm !== null && k === 0 ? `echo ran >> ${process.env.UT_ROOT}/tool-${tm[1]}` : /ASK/.test(prompt) && k === 0 ? 'fy agenda add "MK-ask which one do you want" --kind choice --option Alpha --option Beta --title "Walk question" --premise "the walk needs one answer" --context "made-up test question" 2>&1 | head -3; echo asked' : slow !== null && k < Number(slow[1]) ? 'sleep 4' : '';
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
    const rzx = /RAISE (\w+)/.exec(last);
    const wantTool = (tmx !== null || rzx !== null) && lastIn?.type !== 'function_call_output';
    const mmx = /MCP (\w+) (\w+)/.exec(last);
    if (mmx !== null && lastIn?.type === 'function_call_output') mcpRes.set(mmx[1] as string, JSON.stringify((lastIn as { output?: unknown }).output ?? '').replace(/\s+/g, ' ').slice(0, 300));
    const wantMcp = mmx !== null && lastIn?.type !== 'function_call_output';
    const mcpCx = mmx === null ? '' : ([...cxTools].find(x => x === mmx[2] || x.endsWith('__' + mmx[2]) || x.endsWith(mmx[2] as string)) ?? 'mcp__ferretry__' + mmx[2]);
    const toolName = [...cxTools].find(x => /^shell$|shell_command|exec_command/.test(x)) ?? 'exec_command';
    const toolCmd = rzx !== null ? `{ command -v fy; fy agenda add "MK-in-${rzx[1]} please pick one" --kind reply --title "In shell ${rzx[1]}" --premise walk --context made-up; echo rc=$?; } > ${process.env.UT_ROOT}/raise-${rzx[1]}.txt 2>&1` : `echo ran >> ${process.env.UT_ROOT}/tool-${tmx?.[1] ?? 'x'}`;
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

// ======================= A1: the new agenda, update d1ecc3b9c8 -> e82d5f1b5a -> back -> forward =======================
const ferrets: Record<string, string> = {};
const j = (s: string, n = 220): string => s.replace(/\s+/g, ' ').slice(0, n);
const h6 = (s: string | Uint8Array): string => createHash('sha256').update(s).digest('hex').slice(0, 6);
type Item = { id: string; hash: string; title: string; kind: string; text: string };
const raised: { id: string; who: string; title: string }[] = [];
const readItems = (): Item[] => {
  const open = fy(TREE, ['agenda', 'open']);
  const ids = [...new Set([...raised.map(r => r.id), ...(open.out.match(/\^[A-Z]+\d+/g) ?? []).map(x => x.slice(1))])];
  const items: Item[] = [];
  for (const id of ids) {
    const owner = raised.find(r => r.id === id)?.who;
    const sh = fy(TREE, ['agenda', 'show', id, '--yaml', ...(owner !== undefined ? ['--session', ferrets[owner] as string] : ['--session', ferrets.m1 as string])]);
    const t = sh.out;
    items.push({ id, hash: h6(t), title: (raised.find(r => r.id === id)?.title ?? /^title:\s*(.*)$/m.exec(t)?.[1] ?? /^subject:\s*(.*)$/m.exec(t)?.[1] ?? '?').slice(0, 40), kind: (/^(?:kind|type):\s*(\S+)/m.exec(t)?.[1] ?? '?') + '|' + (/^(?:status|state|phase|resolution)\w*:\s*(\S+)/m.exec(t)?.[0] ?? 'no-status-line').replace(/\s+/g, ' ').slice(0, 30) + '|inOpen:' + (open.out.includes('^' + id) ? 'yes' : 'NO'), text: t });
  }
  return items;
};
const agendaFiles = (): string => {
  const rows: string[] = [];
  const wd = (d: string, depth: number): void => {
    if (depth > 6 || !existsSync(d)) return;
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { wd(p, depth + 1); continue; }
      if (!/agenda|asks/i.test(p) || /(\.log|\.lock|\.sock|cache)/.test(p) || st.size > 3_000_000) continue;
      rows.push(p.slice(HOME.length + 1) + ':' + h6(readFileSync(p)));
    }
  };
  wd(HOME, 0);
  return rows.length + ' agenda files, digest ' + h6(rows.sort().join('\n')) + ' [' + rows.sort().slice(0, 30).join(' ') + ']';
};
let prev: Item[] = [];
const agendaState = (label: string): Item[] => {
  const items = readItems();
  out('\n##### AGENDA ' + label + ' [agenda open: ' + j(fy(TREE, ['agenda', 'open']).out, 400) + ']' + ': ' + items.length + ' items read, ' + items.filter(i => i.kind.endsWith('inOpen:yes')).length + ' in agenda open');
  for (const it of items) {
    const was = prev.find(p => p.id === it.id);
    out('  ^' + it.id + ' [' + it.kind + '] "' + it.title + '" yaml ' + it.hash + (was === undefined ? (prev.length > 0 ? ' NEW HERE' : '') : was.hash === it.hash ? ' same as before' : ' CHANGED since before'));
  }
  for (const p of prev) if (!items.some(i => i.id === p.id)) out('  GONE since before (answered/closed/lost?): ^' + p.id + ' "' + p.title + '"');
  const ids = items.map(i => i.id);
  const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
  out('  each item once: ' + (dup.length === 0 ? 'yes' : 'NO, doubled: ' + dup.join(',')));
  out('  ' + agendaFiles());
  for (const w of ['ls', 'all', 'history']) { const r = fy(TREE, ['agenda', w]); out('  fy agenda ' + w + ' -> exit ' + r.code + ' ' + j(r.out + r.err, 150)); }
  const tk = fy(TREE, ['task', 'ls']); out('  tasks: exit ' + tk.code + ' ' + j(tk.out + tk.err, 200));
  const lp = fy(TREE, ['loop', 'list']); out('  loops: exit ' + lp.code + ' ' + j(lp.out + lp.err, 200));
  prev = items;
  return items;
};
const idOf = (items: Item[], title: string): string => items.find(i => i.title.includes(title))?.id ?? '';
const answer = async (id: string, session: string, args: string[], mark: string, label: string): Promise<void> => {
  if (id === '') { out('  ANSWER ' + label + ': no such item'); return; }
  const before = asked.get(mark) ?? 0;
  const body: Record<string, unknown> = { action: 'resolve', id, note: mark + ' ' + label };
  if (args[0] === '--choice') body.response = { kind: 'multiple-choice', choice: args[1] };
  else if (args[0] === '--approve') body.response = { kind: 'permission', decision: 'approve' };
  else if (args[0] === '--good') body.response = { kind: 'answer-review', verdict: 'good' };
  else if (args[0] === '--answer') body.response = { kind: 'open-question', answer: mark + ' ' + String(args[1]).slice(0, 60) };
  const r = await call('POST', '/v1/ferrets/' + session + '/agenda', body);
  out('  ANSWER (owner, POST /v1/ferrets/<id>/agenda) ' + label + ' ^' + id + ' -> HTTP ' + r.status + ' ' + j(r.text, 200));
  await sleep(30_000);
  out('    model asked with ' + mark + ': ' + ((asked.get(mark) ?? 0) - before) + ' time(s) (exactly 1 wanted)');
};

// ---- the home, on the OLD build
for (const [name, h, mk] of [['c1', 'claude-code', 'MK-c1'], ['c2', 'claude-code', 'MK-c2'], ['c3', 'claude-code', 'MK-c3'], ['x1', 'codex', 'MK-x1']] as const) ferrets[name] = await start(h, name, `${mk} hello`);
for (let i = 0; i < 60; i++) { if (['c1', 'c2', 'c3', 'x1'].every(n => transcript(ferrets[n] as string).includes(`REPLY(MK-${n})`))) break; await sleep(2000); }
ferrets.m1 = await start('claude-code', 'm1-mid', 'MK-m1 ASK SLOW30');
ferrets.m2 = await start('codex', 'm2-mid', 'MK-m2 SLOW75');
await sleep(12_000);
for (const q of ['MK-q1', 'MK-q2', 'MK-q3']) { const s = fy(TREE, ['send', ferrets.m1 as string, `${q} queued while busy`]); out(`queued ${q}: send -> ${s.code} ${j(s.out + s.err, 80)}`); await sleep(5000); }

// tmux servers + dumpState + snap (as in u.ts)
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


// ---- raise an item of EVERY old kind on the OLD build (as the ferrets would: fy agenda add with flags), a task and a loop
const addItem = (who: string, title: string, kindArgs: string[]): void => {
  const r = fy(TREE, ['agenda', 'add', 'Please decide: ' + title, '--title', title, '--premise', 'The Marlowe & Finch jam shop needs this', '--context', 'made-up context for the walk', '--session', ferrets[who] as string, ...kindArgs]);
  const idm = /\^([A-Z]+\d+)/.exec(r.out + r.err)?.[1]; if (idm !== undefined) raised.push({ id: idm, who, title });
  out('  raise "' + title + '" (' + who + ') -> exit ' + r.code + ' ' + j(r.out + r.err, 110));
};
out('\n=== RAISING on the OLD build (d1ecc3b9c8)');
addItem('c1', 'Pick a label', ['-k', 'choice', '-o', 'MK-optA: spring label', '-o', 'MK-optB: summer label']);
addItem('c2', 'Ship the order', ['-k', 'permission']);
addItem('c3', 'Review the jar page', ['-k', 'review']);
addItem('c1', 'Pack the boxes', ['--todo', '--step', 'Open the shop page', '--step', 'Check the price list']);
addItem('c2', 'Prices changed', ['-k', 'info']);
addItem('c3', 'Which jam first', ['-k', 'reply']);
addItem('c1', 'Jar order form', ['-k', 'form', '--field', 'size|one|Which jar size?|small|large', '--field', 'word|text|A word for the label?', '--field', 'gift|yesno|Gift wrap?']);
const tk = fy(TREE, ['task', 'new', '--assignee', ferrets.c1 as string, '--kind', 'feature', '--public', '--new', '--title', 'Jam label refresh', '--ask', 'Please refresh the jar label', '--ask-source', 'https://example.com/made-up', '--summary', 'made-up', '--how-to-test', '1. look']);
out('  task -> exit ' + tk.code + ' ' + j(tk.out + tk.err, 160));
const lh = fy(TREE, ['loop', 'new', '--help']); out('  loop new --help: ' + j(lh.out + lh.err, 700));
const lp = fy(TREE, ['loop', 'new', '--project', 'unfiled', '--runtime', 'cc-env', '--title', 'Jam stock check', '--goal', 'know the jam stock', '--brief', 'MK-loop look at the jam stock', '--every', '0 9 * * *', '--tz', 'America/Los_Angeles']); out('  loop new -> exit ' + lp.code + ' ' + j(lp.out + lp.err, 200));
await sleep(15_000);
let items = agendaState('P0 OLD (d1ecc3b9c8), before the swap');
await snap('P0 old, mid-turn ferrets working');
await dumpState('P0 OLD');
const dh = fy(TREE, ['agenda', 'done', '--help']); out('  agenda done --help: ' + j(dh.out + dh.err, 900));

// ---- HELD APPROVAL on the old build (S78): lessons.yaml maxMinersPerRun 2 -> 5, and an answer given just before the swap
const lf = join(HOME, 'config', 'lessons.yaml');
out('\n=== HELD APPROVAL: config/lessons.yaml before: ' + (existsSync(lf) ? j(readFileSync(lf, 'utf8'), 300) : '(absent)'));
const cur = existsSync(lf) ? readFileSync(lf, 'utf8') : '';
writeFileSync(lf, /maxMinersPerRun:/.test(cur) ? cur.replace(/maxMinersPerRun:\s*\d+/, 'maxMinersPerRun: 5') : cur + (cur.endsWith('\n') || cur === '' ? '' : '\n') + 'maxMinersPerRun: 5\n');
const lim = join(HOME, 'config', 'limits.yaml');
out('  limits.yaml before: ' + (existsSync(lim) ? j(readFileSync(lim, 'utf8'), 200) : '(absent)'));
writeFileSync(lim, 'enabled: false\n');
await sleep(15_000);
const hold = async (label: string): Promise<void> => {
  const st = fy(TREE, ['config', 'status']); const ck = fy(TREE, ['config', 'check']);
  out('  [held ' + label + '] config status FULL: ' + j(st.out + st.err, 2200));
  const gs = await call('GET', '/v1/config/status');
  out('  [held ' + label + '] GET /v1/config/status: HTTP ' + gs.status + ' ' + j(gs.text, 1800));
  for (const f of ['lessons.yaml', 'limits.yaml']) { const sw = fy(TREE, ['config', 'show', f]); out('  [held ' + label + '] fy config show ' + f + ': ' + j(sw.out + sw.err, 700)); }
  out('  [held ' + label + '] config check: exit ' + ck.code + ' ' + j(ck.out + ck.err, 300));
  out('  [held ' + label + '] limits.yaml on disk: ' + (existsSync(lim) ? j(readFileSync(lim, 'utf8'), 100) : '(absent)') + '; fy config show limits.yaml: ' + j((fy(TREE, ['config', 'show', 'limits.yaml']).out), 260));
  out('  [held ' + label + '] lessons.yaml now: ' + (existsSync(lf) ? j(readFileSync(lf, 'utf8'), 200) : '(absent)'));
  const op = fy(TREE, ['agenda', 'open']).out; out('  [held ' + label + '] agenda open mentions lessons/config/held: ' + j((op.match(/[^\n]*(lesson|held|config|loosen)[^\n]*/gi) ?? ['(no line)']).join(' | '), 300));
};
await hold('old, before the swap');
const ch = fy(TREE, ['config', '--help']); out('  fy config --help: ' + j(ch.out + ch.err, 500));
items = agendaState('P0b OLD, with the held change raised');
// the owner answers m1's own question just before the swap (m1 may still be mid-turn)
const a1id = items.find(i => i.title.includes('Walk question'))?.id ?? '';
const alphaB = asked.get('Alpha') ?? 0;
const preAns = await call('POST', '/v1/ferrets/' + (ferrets.m1 as string) + '/agenda', { action: 'resolve', id: a1id, response: { kind: 'multiple-choice', choice: 'Alpha' } });
out('  OWNER ANSWER just before the swap (old build, m1 state ' + fy(TREE, ['ps']).out.split('\n').filter(l => /m1-mid/.test(l)).join(' ').replace(/\s+/g, ' ').slice(0, 60) + ') ^' + a1id + ' choice Alpha -> HTTP ' + preAns.status + ' ' + j(preAns.text, 160));

const raiseInShell = async (who: string, tag: string, label: string): Promise<string> => {
  const fl = join(process.env.UT_ROOT as string, 'raise-' + tag + '.txt');
  rmSync(fl, { force: true });
  const s = fy(TREE, ['send', ferrets[who] as string, 'MK-' + tag + ' RAISE ' + tag]);
  for (let i = 0; i < 30 && !existsSync(fl); i++) await sleep(2000);
  await sleep(4000);
  const txt = existsSync(fl) ? readFileSync(fl, 'utf8') : '(no file: the command did not run)';
  const id = /\^?([A-Z]+\d+)/.exec(txt.replace(/rc=\d+/, ''))?.[1] ?? '';
  out('  IN-SHELL raise ' + label + ' (' + who + '): send ' + s.code + '; the pane printed: ' + j(txt, 260));
  if (id !== '') raised.push({ id, who, title: 'In shell ' + tag });
  return id;
};
const answerIdle = async (who: string, id: string, tag: string, label: string): Promise<void> => {
  if (id === '') { out('  ANSWER idle ' + label + ': no item id'); return; }
  const mark = 'MK-ans' + tag; const before = asked.get(mark) ?? 0;
  const sh0 = fy(TREE, ['agenda', 'show', id, '--session', ferrets[who] as string]);
  const sj = fy(TREE, ['agenda', 'show', id, '--json', '--session', ferrets[who] as string]);
  out('  raisedBy of ^' + id + ' (agenda show --json): ' + ((/"raisedBy"\s*:\s*"?(\w+)/.exec(sj.out)?.[1]) ?? '(no raisedBy field; ' + j(sj.out, 160) + ')'));
  const r = await call('POST', '/v1/ferrets/' + (ferrets[who] as string) + '/agenda', { action: 'resolve', id, response: { kind: 'open-question', answer: mark + ' raspberry' } });
  await sleep(30_000);
  out('  ANSWER idle ' + label + ' ^' + id + ' (ferret ' + who + ' idle) -> HTTP ' + r.status + '; model asked with ' + mark + ': ' + ((asked.get(mark) ?? 0) - before) + ' time(s); item as the ferret reads it before: ' + j(sh0.out, 120));
};
out('\n=== NON-BLOCKING item raised INSIDE the ferret shell on the OLD build, answered with the ferret idle');
const r0 = await raiseInShell('c2', 'r0', 'non-blocking, OLD build');
await answerIdle('c2', r0, 'r0', 'OLD build');

// ---- P1: swap to the NEW build
await stopDaemon('SIGTERM');
process.env.UT_CBIN = NEW; relink(NEW);
up = await startDaemon('a1-new', TREE);
out('\n=== P1 SWAP old -> new (e82d5f1b5a): ready=' + up.ready);
await sleep(20_000);
await hold('P1 new, after the swap');
out('\n=== AFTER the swap, ferrets of the OLD build (no restart) raise from their own pane');
const r1 = await raiseInShell('c1', 'r1', 'Claude Code, made BEFORE the swap, no restart');
const r2 = await raiseInShell('x1', 'r2', 'Codex, made BEFORE the swap, no restart');
await answerIdle('c1', r1, 'r1', 'new build (item raised by an old-rules Claude)');
items = agendaState('P1 NEW, right after the swap');
await sleep(25_000);
out('  Alpha answer delivered to m1: asked ' + ((asked.get('Alpha') ?? 0) - alphaB) + ' time(s) (exactly 1); queued messages asked: q1 ' + (asked.get('MK-q1') ?? 0) + ' q2 ' + (asked.get('MK-q2') ?? 0) + ' q3 ' + (asked.get('MK-q3') ?? 0) + ' (exactly 1 each)');
await dumpState('P1 NEW');
for (const it of items.slice(0, 2)) { const old = prev; void old; }
// answer one of each answerable kind ON THE NEW BUILD
await answer(idOf(items, 'Pick a label'), ferrets.c1 as string, ['--choice', 'MK-optA'], 'MK-optA', 'choice (new build)');
await answer(idOf(items, 'Ship the order'), ferrets.c2 as string, ['--approve', '--note', 'MK-perm go ahead'], 'MK-perm', 'permission (new build)');
items = agendaState('P1b NEW, after two answers');
await snap('P1 new');

// ---- P2: way BACK to the old build
await stopDaemon('SIGTERM');
process.env.UT_CBIN = OLD; relink(OLD);
up = await startDaemon('a1-back', TREE);
out('\n=== P2 WAY BACK new -> old: ready=' + up.ready);
await sleep(15_000);
await hold('P2 back on old');
items = agendaState('P2 BACK on the OLD build (reads what the new build wrote)');
await dumpState('P2 BACK');
await answer(idOf(items, 'Which jam first'), ferrets.c3 as string, ['--answer', 'MK-reply raspberry'], 'MK-reply', 'reply (old build, after the way back)');
await answer(idOf(items, 'Pack the boxes'), ferrets.c1 as string, ['--note', 'MK-todo done'], 'MK-todo', 'to-do (old build, after the way back)');
items = agendaState('P2b BACK, after two answers');

// ---- P3: FORWARD again
await stopDaemon('SIGTERM');
process.env.UT_CBIN = NEW; relink(NEW);
up = await startDaemon('a1-fwd', TREE);
out('\n=== P3 FORWARD old -> new again: ready=' + up.ready);
await sleep(20_000);
await hold('P3 forward on new');
items = agendaState('P3 FORWARD on the NEW build');
await dumpState('P3 FORWARD');
// what an OLD-rules ferret reads on the new build (no restart): the old commands
const someId = idOf(items, 'Jar order form');
for (const args of [['agenda', 'patch', someId], ['agenda', 'answer', someId, 'MK-oldrule text']]) { const r = fy(TREE, [...args, '--session', ferrets.c1 as string]); out('  OLD COMMAND ' + args.slice(0, 2).join(' ') + ' -> exit ' + r.code + ' ' + j(r.out + r.err, 400)); }
const sh = fy(TREE, ['agenda', 'show', someId, '--yaml', '--session', ferrets.c1 as string]); const f = join(process.env.UT_ROOT as string, 'form.yaml'); writeFileSync(f, sh.out);
const pt = fy(TREE, ['agenda', 'put', someId, '--file', f, '--session', ferrets.c1 as string]); out('  put the item back unchanged -> exit ' + pt.code + ' ' + j(pt.out + pt.err, 300));
await sleep(5000);
items = agendaState('P3b after the put');
await answer(idOf(items, 'Review the jar page'), ferrets.c3 as string, ['--good', '--note', 'MK-review looks good'], 'MK-review', 'review (new build, forward)');
await answer(idOf(items, 'Jar order form'), ferrets.c1 as string, ['--answer', 'MK-form size=small'], 'MK-form', 'form (new build, forward)');
await answer(idOf(items, 'Prices changed'), ferrets.c2 as string, ['--note', 'MK-info seen'], 'MK-info', 'info (new build, forward)');
items = agendaState('P3a after form+info');
const etagOf = (txt: string): string => /etag:\s*([0-9a-f]{40,64})/.exec(txt)?.[1] ?? '';
const peek = fy(TREE, ['config', 'confirm', 'limits.yaml']); const et = etagOf(peek.out + peek.err);
out('  fy config confirm limits.yaml (no terminal) -> exit ' + peek.code + ' ' + j(peek.out + peek.err, 400));
const cf = fy(TREE, ['config', 'confirm', 'limits.yaml', '--etag', et]); out('  ALLOW the held change (fy config confirm limits.yaml --etag) -> exit ' + cf.code + ' ' + j(cf.out + cf.err, 300));
await sleep(8000);
await hold('P3 after allow');
const cf2 = fy(TREE, ['config', 'confirm', 'limits.yaml', '--etag', et]); out('  second allow with the same etag (nothing should be left) -> exit ' + cf2.code + ' ' + j(cf2.out + cf2.err, 200));
writeFileSync(lim, 'enabled: false\nionice: false\n'); await sleep(12_000);
const pk2 = fy(TREE, ['config', 'discard', 'limits.yaml']); const et2 = etagOf(pk2.out + pk2.err);
await hold('P3 second change waiting');
const dc = fy(TREE, ['config', 'discard', 'limits.yaml', '--etag', et2]); out('  DISCARD the waiting change (etag ' + et2.slice(0, 8) + ') -> exit ' + dc.code + ' ' + j(dc.out + dc.err, 300));
await sleep(5000); await hold('P3 after discard'); const dc2 = fy(TREE, ['config', 'discard', 'limits.yaml', '--etag', et2]); out('  second discard -> exit ' + dc2.code + ' ' + j(dc2.out + dc2.err, 200));

for (const who of ['c1', 'x1', 'm1']) { const rr = fy(TREE, ['restart', ferrets[who] as string]); out('  Restart CLI ' + who + ' -> ' + rr.code + ' ' + j(rr.out + rr.err, 100)); }
await sleep(40_000);
items = agendaState('P4 after Restart CLI of c1, x1, m1');
await snap('P4 after Restart CLI');
await dumpState('P4');
out('\nA1 DONE');
claudeSrv.stop(true); codexSrv.stop(true);
await stopDaemon('SIGTERM').catch(() => undefined);
process.exit(0);
