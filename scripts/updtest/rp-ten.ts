/**
 * rp-ten.ts — E2: TEN FERRET STARTS AT ONCE, with and without a gh the daemon trusts (4681, keli). UT_PROG=cc (the REAL Claude Code at a made-up model server)
 * or cx (the REAL Codex at a made-up Responses server), through the compiled daemon in UT_CBIN; no login of a person, no token, relay off.
 * UT_ROUNDS = comma list: none (no gh), gh (a link <daemon HOME>/.nix-profile/bin/gh to UT_GH, the real gh of the nix store, NEVER signed in). A 'gh' round counts only if
 * <FY_HOME>/state/git-accounts/agent-homes/gh/shims/gh exists. Per round: starts accepted, refused (with the words), first message once each, name + folder, closed-config warnings in the log.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, PROJ, USER_HOME, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const TREE = process.env.UT_TREE_KEY ?? 'f5-base';
const PROG = process.env.UT_PROG ?? 'cc';
const ROUNDS = (process.env.UT_ROUNDS ?? 'none,gh,gh').split(',');
const GH = process.env.UT_GH ?? '';
const out = (line = ''): void => console.log(line);
const KEY = `made-up-key-${crypto.randomUUID()}`;
const NAMES = ['Jam shop website', 'Label printer - drivers?', 'Fix: "Open" hours', "Dolores's menu & prices", 'Café menu 🦝', 'Ünïcode naïve', 'plain', 'Check the start page', 'x'.repeat(40) + ' long name', 'Price list (50% off)'];
const countIn = (s: string, n: string): number => s.split(n).length - 1;
type Seen = { mk: string; first: boolean };
const seen: Seen[] = [];
const flatText = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (b?.type === 'text' || b?.type === 'input_text' ? String(b.text) : '')).join('\n') : '');
const mkOf = (prompt: string): string => { let p = prompt; const fm = /(\/\S*turns\/turn-\d+\.md)/.exec(p); if (fm !== null) { try { p += ' ' + readFileSync(fm[1] as string, 'utf8'); } catch { /* none */ } } return /MK-[\w-]+/.exec(p)?.[0] ?? 'none'; };
const sseEvent = (e: Record<string, unknown>): Uint8Array => new TextEncoder().encode(`event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`);
let nModel = 0;
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text); } catch { return {}; } })() as Record<string, any>;
    const n = ++nModel;
    if (PROG === 'cc') {
      const msgs = (body.messages ?? []) as { role?: string; content?: unknown }[];
      if (body.stream !== true) return Response.json({ id: `m${n}`, type: 'message', role: 'assistant', model: 'fake', content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 5, output_tokens: 2 } });
      const users = msgs.filter(m => m.role === 'user' && flatText(m.content).trim() !== '');
      const mk = mkOf(flatText(users[users.length - 1]?.content));
      if (mk !== 'none' && (body.tools?.length ?? 0) > 0) seen.push({ mk, first: !msgs.some(m => m.role === 'assistant') });
      const message = { id: `msg_${n}`, type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
      const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }], ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `REPLY(${mk})` } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }], ['message_stop', { type: 'message_stop' }]];
      return new Response(ev.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
    }
    const inputs = (body.input ?? []) as { role?: string; content?: unknown }[];
    const userTexts = inputs.filter(i => i.role === 'user').map(i => flatText(i.content));
    const mk = mkOf(userTexts[userTexts.length - 1] ?? '');
    if (mk !== 'none') seen.push({ mk, first: !inputs.some(i => i.role === 'assistant') });
    const out_text = `REPLY(${mk})`;
    const item = { type: 'message', id: `msg-${n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: out_text, annotations: [] }] };
    const response = { id: `response-${n}`, object: 'response', created_at: 1, model: 'fake-model', status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } };
    return new Response(new ReadableStream({ start(c) {
      c.enqueue(sseEvent({ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }));
      c.enqueue(sseEvent({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } }));
      c.enqueue(sseEvent({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: out_text }));
      c.enqueue(sseEvent({ type: 'response.output_item.done', output_index: 0, item }));
      c.enqueue(sseEvent({ type: 'response.completed', response }));
      c.close();
    } }), { headers: { 'content-type': 'text/event-stream' } });
  },
});
say(`made-up ${PROG === 'cc' ? 'messages' : 'responses'} server on 127.0.0.1:${server.port}`);

prepWorld();
const real = PROG === 'cc' ? (process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude') : (process.env.CODEX_SIT_BINARY ?? join(process.env.HOME ?? '', '.cache/ferretry/codex/0.170.0/codex'));
const prog = PROG === 'cc' ? 'claude' : 'codex';
rmSync(join(BIN, prog), { force: true }); symlinkSync(real, join(BIN, prog)); chmodSync(join(BIN, prog), 0o755);
if (process.env.UT_CBIN !== undefined) { rmSync(join(BIN, 'fy'), { force: true }); symlinkSync(join(process.env.UT_CBIN, 'fy'), join(BIN, 'fy')); }
const bash = Bun.which('bash'); if (bash !== null && !existsSync(join(BIN, 'sh'))) symlinkSync(bash, join(BIN, 'sh'));
const ver = Bun.spawnSync([join(BIN, prog), '--version'], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString().trim();
const cbin = process.env.UT_CBIN as string;
out(`##### RP-TEN ${PROG} build ${cbin.split('/').pop()} rounds ${ROUNDS.join(',')}; program ${ver}; made-up model; no login of a person; gh to link: ${GH || '(none)'}`);

let runtime = '';
let harness = '';
if (PROG === 'cx') {
  const codexHome = join(USER_HOME, '.codex'); mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  writeFileSync(join(codexHome, 'config.toml'), `model = "fake-model"\nmodel_provider = "fake"\ncheck_for_update_on_startup = false\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${server.port}/v1"\nwire_api = "responses"\n[analytics]\nenabled = false\n`);
  writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-not-a-real-key' }), { mode: 0o600 });
}
const up = await startDaemon('rpten', TREE);
if (!up.ready) { out('DAEMON DID NOT START'); process.exit(2); }
if (PROG === 'cc') {
  const s = fy(TREE, ['secret', 'set', 'CC_MADE_UP_KEY'], KEY);
  fy(TREE, ['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']);
  const r = fy(TREE, ['login', 'add', 'claude-code', '--id', 'cc-env', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:CC_MADE_UP_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${server.port}`]);
  out(`setup: secret ${s.code}; login cc-env -> ${r.code}`);
  await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
  runtime = 'cc-env'; harness = 'claude-code';
} else {
  const link = fy(TREE, ['runtime', 'link', 'codex', '--yes', '--name', 'cx-host']);
  out(`runtime link codex -> ${link.code}`);
  runtime = 'cx-host'; harness = 'codex';
}
out(`runtimes: ${fy(TREE, ['runtime', 'ls']).out.replace(/\s+/g, ' ').slice(0, 260)}`);
await sleep(Number(process.env.UT_FIRST_DELAY ?? '25') * 1000);

const ghLink = join(USER_HOME, '.nix-profile/bin/gh');
const shim = join(HOME, 'state/git-accounts/agent-homes/gh/shims/gh');
const logWarn = (): number => { let n = 0; const dir = join(HOME, 'logs'); try { for (const f of readdirSync(dir)) { if (!/fyd/.test(f)) continue; const t = readFileSync(join(dir, f), 'utf8'); n += countIn(t, 'closed gh config could not be made ready') + countIn(t, 'GitHub client unavailable'); } } catch { /* none */ } return n; };

let ri = 0;
for (const mode of ROUNDS) {
  ri++;
  mkdirSync(join(USER_HOME, '.nix-profile/bin'), { recursive: true });
  rmSync(ghLink, { force: true });
  if (mode === 'gh') { if (GH === '') { out(`ROUND ${ri} gh: NOT LOOKED AT (UT_GH empty)`); continue; } symlinkSync(GH, ghLink); }
  const warn0 = logWarn();
  const t0 = Date.now();
  const tag = `T${ri}`;
  // the real gh (never signed in) answers its own version through the link, so the link is a working program
  const ghVer = mode === 'gh' ? Bun.spawnSync([ghLink, '--version'], { stdout: 'pipe', stderr: 'pipe', env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GH_CONFIG_DIR: '/nonexistent' } }).stdout.toString().split('\n')[0] : '';
  const results = await Promise.all(NAMES.map(async (name, i) => {
    const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name, prompt: `MK-${tag}-${i} first task` }).catch(e => ({ status: 0, text: String(e), json: undefined }));
    return { i, name, status: r.status, id: String(r.json?.id ?? ''), text: r.status < 300 ? '' : String(r.text).slice(0, 160) };
  }));
  const refused = results.filter(r => r.status >= 300 || r.id === '');
  out(`ROUND ${ri} (${mode}) at once: accepted ${results.length - refused.length}/10 in ${Date.now() - t0} ms; REFUSED ${refused.length}${refused.length === 0 ? '' : ': ' + refused.map(r => `#${r.i} ${r.status} ${r.text}`).join(' | ')}`);
  out(`  gh link ${mode === 'gh' ? 'present -> ' + ghVer : 'absent'}; shim file ${existsSync(shim) ? 'EXISTS' : 'not there'} (${shim.replace(HOME, '<FY_HOME>')})${mode === 'gh' && !existsSync(shim) ? '  => THIS ROUND DOES NOT COUNT' : ''}`);
  for (let k = 0; k < 90; k++) { if (results.every(r => r.id === '' || seen.some(s => s.mk === `MK-${tag}-${r.i}`))) break; await sleep(1000); }
  await sleep(3000);
  const problems: string[] = [];
  for (const r of results) {
    if (r.id === '') continue;
    const mk = `MK-${tag}-${r.i}`;
    const first = seen.filter(s => s.mk === mk && s.first).length;
    const rec = await call('GET', `/v1/ferrets/${r.id}`).catch(() => undefined);
    const j = JSON.stringify(rec?.json ?? {});
    const nameOk = j.includes(JSON.stringify(r.name).slice(1, -1)) || j.includes(r.name);
    const folderOk = j.includes(PROJ);
    if (first !== 1 || !nameOk || !folderOk) problems.push(`#${r.i} first message x${first}, name ${nameOk ? 'ok' : 'WRONG'}, folder ${folderOk ? 'ok' : 'WRONG'}`);
  }
  out(`  first message once each / right name / right folder: ${problems.length === 0 ? 'ALL ' + (results.length - refused.length) + ' OK' : 'PROBLEMS: ' + problems.join(' | ')}; closed-config / client-unavailable lines added to the log: ${logWarn() - warn0}`);
  for (const r of results) if (r.id !== '') fy(TREE, ['stop', r.id]);
  await sleep(4000);
}
out('\nRP-TEN DONE');
server.stop(true);
await stopDaemon('SIGTERM').catch(() => undefined);
void lstatSync;
process.exit(0);
