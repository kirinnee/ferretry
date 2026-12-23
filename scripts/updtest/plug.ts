/**
 * plug.ts <tree> — `fy plugin off ferretry-harness`: what a start on Ferretry's own agent (strict, free) says, whether the other runtimes (real Claude Code, real Codex)
 * still start, whether `fy plugin on` brings it back, and the same over a daemon restart. Compiled fy/fyd, own home, made-up model server, no login.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, PROJ, USER_HOME, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon, TREES } from './lib.ts';

const tree = process.argv[2] ?? '';
if (tree === '' || !existsSync(TREES[tree] as string)) throw new Error('usage: plug.ts <treeKey>');
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const REPLY = 'SYNTHETIC-REPLY-PLUG';
const model = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return url.pathname.endsWith('/models') ? Response.json({ data: [{ id: 'claude-haiku-4-5', type: 'model', display_name: 'claude-haiku-4-5', created_at: '2025-10-01T00:00:00Z' }], has_more: false, first_id: 'claude-haiku-4-5', last_id: 'claude-haiku-4-5' }) : Response.json({});
    const text = await request.text();
    const body = (() => { try { return JSON.parse(text) as { stream?: boolean; model?: string }; } catch { return {}; } })();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model ?? 'fake-model', content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json(message);
    const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }], ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }], ['message_stop', { type: 'message_stop' }]];
    return new Response(ev.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  },
});
prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
symlinkSync(ccBin, join(BIN, 'claude'));
chmodSync(join(BIN, 'claude'), 0o755);
if (process.env.UT_CBIN !== undefined && !existsSync(join(BIN, 'fy'))) symlinkSync(join(process.env.UT_CBIN, 'fy'), join(BIN, 'fy'));
const codexBinary = process.env.CODEX_SIT_BINARY ?? join(process.env.HOME ?? '', '.cache/ferretry/codex/0.170.0/codex');
const codexHome = join(USER_HOME, '.codex');
mkdirSync(codexHome, { recursive: true, mode: 0o700 });
writeFileSync(join(codexHome, 'config.toml'), `model_provider = "fake"\ncheck_for_update_on_startup = false\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${model.port}/v1"\nwire_api = "responses"\n[analytics]\nenabled = false\n[features]\nplugins = false\napps = false\n[tui]\nscreen_reader_detection_done = true\n[projects.${JSON.stringify(PROJ)}]\ntrust_level = "trusted"\n`);
writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-not-a-real-key' }), { mode: 0o600 });
if (!existsSync(join(BIN, 'codex'))) symlinkSync(codexBinary, join(BIN, 'codex'));
let up = await startDaemon('plug1', tree);
if (!up.ready) { say('DAEMON DID NOT START'); process.exit(2); }
const one = (r: { code: number; out: string; err: string }): string => `exit ${r.code}: ${(r.out + ' ' + r.err).replace(/\s+/g, ' ').trim().slice(0, 420)}`;
fy(tree, ['secret', 'set', 'PLUG_KEY'], `made-up-${crypto.randomUUID()}`);
say(`runtime link claude-code: ${one(fy(tree, ['runtime', 'link', 'claude-code', '--yes', '--name', 'plug-cc-host']))}`);
say(`runtime link codex: ${one(fy(tree, ['runtime', 'link', 'codex', '--yes', '--name', 'plug-codex']))}`);
say(`login claude env: ${one(fy(tree, ['login', 'add', 'claude-code', '--id', 'plug-env', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:PLUG_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${model.port}`]))}`);
say(`login own agent (custom gateway): ${one(fy(tree, ['login', 'add', 'custom-gateway', '--id', 'plug-key', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:PLUG_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${model.port}`, '--env', 'ANTHROPIC_MODEL=claude-haiku-4-5']))}`);
say(`model-list refresh: ${(await call('POST', '/v1/logins/plug-key/model-list/refresh', {})).text.slice(0, 160)}`);
const put = async (name: string, harness: string): Promise<string> => {
  const staged = await call('POST', '/v1/runtimes/proposals', { change: { kind: 'runtime.put', name, credential: 'plug-key', profile: 'plain', createPlainProfile: true, harness, create: true } });
  const applied = await call('POST', `/v1/runtimes/proposals/${String(staged.json?.id ?? '')}/apply`, {});
  return `staged ${staged.status} ${staged.status >= 300 ? staged.text.slice(0, 200) : ''}, applied ${applied.status} ${applied.text.slice(0, 100)}`;
};
say(`runtime strict: ${await put('ferretry-strict', 'ferretry-strict')}`);
say(`runtime free: ${await put('ferretry-free', 'ferretry-free')}`);
await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
say(`runtimes: ${fy(tree, ['runtime', 'ls']).out.replace(/\s+/g, ' ').slice(0, 500)}`);
const rows: string[] = [];
const starts = async (label: string): Promise<void> => {
  const out: string[] = [];
  for (const [name, harness, runtime] of [['strict', 'ferretry-strict', 'ferretry-strict'], ['free', 'ferretry-free', 'ferretry-free'], ['claude-code', 'claude-code', 'plug-env'], ['codex', 'codex', 'plug-codex']] as const) {
    const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness, mode: 'auto', runtime, name: `P${label.slice(0, 1)}${name.slice(0, 4)}`, prompt: 'hi' });
    out.push(`${name}: HTTP ${r.status}${r.status >= 300 ? ' ' + r.text.slice(0, 230).replace(/\s+/g, ' ') : ' started'}`);
    if (r.json?.id) await call('POST', `/v1/ferrets/${String(r.json.id)}/stop`, {}).catch(() => undefined);
  }
  const line = `${label}\n      ${out.join('\n      ')}`;
  rows.push(line);
  say(line);
};
const restart = async (): Promise<string> => {
  const s = await stopDaemon('SIGTERM').catch(e => ({ pid: 0, exited: true, ms: 0, err: String(e) }));
  up = await startDaemon('plugN', tree);
  return `daemon SIGTERM exited=${s.exited} in ${s.ms} ms, started again ready=${up.ready} in ${up.ms} ms`;
};
const afterCommand = async (): Promise<string> => {
  // a plugin switch asks the daemon to restart itself: if it did, it may be down or already up again
  await sleep(4000);
  let note = '';
  try { const h = await call('GET', '/v1/health'); note = `daemon answers HTTP ${h.status}`; } catch { note = 'daemon does NOT answer'; }
  return note;
};
await starts('1. plugin ON (baseline)');
const off = fy(tree, ['plugin', 'off', 'ferretry-harness']);
say(`2. fy plugin off ferretry-harness -> ${one(off)}`);
rows.push(`2. fy plugin off ferretry-harness -> ${one(off)}`);
if (off.code !== 0 && /yes|confirm|dependents|refus/iu.test(off.out + off.err)) {
  const off2 = fy(tree, ['plugin', 'off', 'ferretry-harness', '--yes']);
  say(`   again with --yes -> ${one(off2)}`);
  rows.push(`   again with --yes -> ${one(off2)}`);
}
const note1 = await afterCommand();
say(`   after the command: ${note1}`);
rows.push(`   after the command: ${note1}`);
say(`   plugin list line: ${fy(tree, ['plugin', 'ls']).out.split('\n').filter(l => /ferretry-harness/u.test(l)).join(' | ').slice(0, 300)}`);
let alive = note1.includes('answers');
if (!alive) { rows.push(`   daemon was down: ${await restart()}`); alive = true; }
await starts('3. plugin OFF, no restart by me yet (as the command left it)');
rows.push(`   ${await restart()}`);
await starts('4. plugin OFF, after a daemon restart (SIGTERM + start)');
const on = fy(tree, ['plugin', 'on', 'ferretry-harness']);
say(`5. fy plugin on ferretry-harness -> ${one(on)}`);
rows.push(`5. fy plugin on ferretry-harness -> ${one(on)}`);
const note2 = await afterCommand();
rows.push(`   after the command: ${note2}`);
if (!note2.includes('answers')) rows.push(`   daemon was down: ${await restart()}`);
await starts('6. plugin ON again (as the command left it)');
rows.push(`   ${await restart()}`);
await starts('7. plugin ON, after a daemon restart');
say(`plugin list line at the end: ${fy(tree, ['plugin', 'ls']).out.split('\n').filter(l => /ferretry-harness/u.test(l)).join(' | ').slice(0, 300)}`);
console.log('\nPLUGIN OFF/ON RESULT');
for (const r of rows) console.log(`  ${r}`);
await stopDaemon('SIGTERM').catch(() => undefined);
model.stop(true);
process.exit(0);
