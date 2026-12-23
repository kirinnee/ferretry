/**
 * rp-cx4.ts — D4 (PR 4616): a compact size on a Codex runtime reaches the Codex process at start, resume and Restart CLI; without one nothing is passed. Measured from the process command line (found by CODEX_HOME in its environment).
 * Real pinned Codex (CODEX_SIT_BINARY or ~/.cache/ferretry/codex/0.170.0/codex) at a made-up Responses server, the compiled daemon in UT_CBIN, no login. Measures the ferret's own AGENTS.md
 * (found under the home) AND the words in the requests the made-up server received. Written beside rp.ts, nothing of rp.ts touched. Never prints a credential.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, PROJ, USER_HOME, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const TREE = process.env.UT_TREE_KEY ?? 'f5-base';
const codexBinary = process.env.CODEX_SIT_BINARY ?? join(process.env.HOME ?? '', '.cache/ferretry/codex/0.170.0/codex');
const out = (line = ''): void => console.log(line);
const countIn = (s: string, needle: string): number => s.split(needle).length - 1;
const sseEvent = (e: Record<string, unknown>): Uint8Array => new TextEncoder().encode(`event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`);
const reqs: { at: number; first: number; second: number; codexOnly: number; prompt: string }[] = [];
let nModel = 0;
const model = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    if (request.method !== 'POST') return new Response('{}', { headers: { 'content-type': 'application/json' } });
    const text = await request.text();
    const body = (() => { try { return JSON.parse(text); } catch { return {}; } })() as { input?: { role?: string; content?: { text?: string }[] | string }[] };
    const inputs = body.input ?? [];
    const userTexts = inputs.filter(i => i.role === 'user').map(i => (typeof i.content === 'string' ? i.content : (i.content ?? []).map(c => c.text ?? '').join(' ')));
    let last = userTexts[userTexts.length - 1] ?? '';
    const fm = /(\/\S*turns\/turn-\d+\.md)/.exec(last);
    if (fm !== null) { try { last += ' ' + readFileSync(fm[1] as string, 'utf8'); } catch { /* none */ } }
    const mk = /MK-\w+/.exec(last)?.[0] ?? 'none';
    const n = ++nModel;
    reqs.push({ at: Date.now(), first: countIn(text, 'first words'), second: countIn(text, 'SECOND words'), codexOnly: countIn(text, 'CODEXONLY-RULE'), prompt: mk });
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
say(`made-up Responses server on 127.0.0.1:${model.port}`);
prepWorld();
const codexHome = join(USER_HOME, '.codex');
mkdirSync(codexHome, { recursive: true, mode: 0o700 });
writeFileSync(join(codexHome, 'config.toml'), `model = "fake-model"\nmodel_provider = "fake"\ncheck_for_update_on_startup = false\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${model.port}/v1"\nwire_api = "responses"\n[analytics]\nenabled = false\n[features]\nplugins = false\napps = false\nresponses_websockets = false\nresponses_websockets_v2 = false\n[tui]\nscreen_reader_detection_done = true\n[projects.${JSON.stringify(PROJ)}]\ntrust_level = "trusted"\n`);
writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-not-a-real-key' }), { mode: 0o600 });
if (!existsSync(join(BIN, 'codex'))) symlinkSync(codexBinary, join(BIN, 'codex'));
const bash = Bun.which('bash');
if (bash !== null && !existsSync(join(BIN, 'sh'))) symlinkSync(bash, join(BIN, 'sh'));
void chmodSync;
const cbin = process.env.UT_CBIN as string;
out(`##### RP-CX4 build ${cbin.split('/').pop()}; Codex ${Bun.spawnSync([codexBinary, '--version'], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString().trim()}; made-up model; no login`);
const up = await startDaemon('rpcx4', TREE);
if (!up.ready) { out('DAEMON DID NOT START'); process.exit(2); }
const link = fy(TREE, ['runtime', 'link', 'codex', '--yes', '--name', 'cx-host']);
out(`runtime link codex -> ${link.code}`);
const rts = fy(TREE, ['runtime', 'ls']).out;
out(`runtimes: ${rts.replace(/\s+/g, ' ').slice(0, 300)}`);
const baseProfile = (/^profile:\s*([\w-]+)/mu.exec(readFileSync(join(HOME, 'config/runtimes/cx-host.yaml'), 'utf8'))?.[1]) ?? 'codex-default';
out(`profile the host runtime uses (the rules profile builds on it, so Codex keeps its made-up provider): ${baseProfile}`);
const loginOf = (/cx-host[^\n]*?Login:\s*([\w-]+)/u.exec(rts)?.[1]) ?? 'codex-you';
out(`login used for the rules runtime: ${loginOf}`);
const cfg = async (path: string, text: string): Promise<string> => {
  const cur = await call('GET', '/v1/config/file?path=' + path);
  const put = await call('PUT', '/v1/config/file', { path, text, etag: cur.json?.etag ?? '' });
  const etag = put.json?.pending?.etag ?? (put.json?.outcome === 'held' ? put.json.etag : undefined);
  const c = await call('POST', '/v1/config/confirm', etag === undefined ? {} : { path, etag }).catch(() => undefined);
  return `${path}: PUT ${put.status}${etag === undefined ? '' : ' held->confirm ' + (c?.status ?? 'none')}`;
};
out('  ' + await cfg('runtimes/cx-compact.yaml', `login: ${loginOf}\nprofile: ${baseProfile}\ncompactAt: 250k\n`));
await sleep(3000);
out(`runtimes: ${fy(TREE, ['runtime', 'ls']).out.replace(/\s+/g, ' ').slice(0, 300)}`);
/** The Codex processes of ONE ferret: every /proc entry whose environment names that ferret's agent home; returns each command line. */
const argvOf = (id: string): string[] => {
  const found: string[] = [];
  for (const pid of Bun.spawnSync(['ls', '/proc'], { stdout: 'pipe' }).stdout.toString().split('\n').filter(p => /^\d+$/.test(p))) {
    try {
      const env = readFileSync(`/proc/${pid}/environ`, 'utf8');
      if (!env.includes(`agent-homes/${id}`) || !env.includes('CODEX_HOME=')) continue;
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim();
      if (/codex/.test(cmd)) found.push(cmd);
    } catch { /* gone */ }
  }
  return found;
};
const show = (label: string, id: string): void => {
  const lines = argvOf(id);
  const withLimit = lines.filter(l => /model_auto_compact_token_limit/.test(l));
  const val = withLimit.map(l => /model_auto_compact_token_limit=(\d+)/.exec(l)?.[1]).join(',');
  const cmd = fy(TREE, ['session', 'compact-at', id]);
  out(`  [${label}] Codex process(es) found: ${lines.length}; with model_auto_compact_token_limit: ${withLimit.length}${val === '' ? '' : ' (=' + val + ')'}; fy session compact-at -> ${cmd.code} ${(cmd.out + cmd.err).replace(/\s+/g, ' ').slice(0, 140)}`);
  if (lines.length === 0) out('    NOT LOOKED AT: no Codex process of this ferret was found in /proc');
};
const waitReply = async (id: string, mk: string): Promise<boolean> => { for (let i = 0; i < 90; i++) { if (fy(TREE, ['transcript', id, '--json', '--limit', '80']).out.includes(`REPLY(${mk})`)) return true; await sleep(1000); } return false; };
const start = async (name: string, prompt: string, runtime: string): Promise<string> => { for (let i = 0; i < 3; i++) { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'codex', mode: 'auto', runtime, name, prompt }); if (r.status < 300) return String(r.json?.id ?? ''); out(`  start refused: HTTP ${r.status} ${r.text.slice(0, 200)}`); await sleep(6000); } return ''; };
await sleep(12000);
for (const [label, runtime] of [['WITH 250k (runtime cx-compact)', 'cx-compact'], ['WITHOUT (runtime cx-host)', 'cx-host']] as const) {
  out(`\n=== D4 ${label}`);
  const tag = runtime === 'cx-compact' ? 'W' : 'N';
  const id = await start('D4' + tag, `MK-D4${tag}a hi`, runtime); out(`  ferret ${id}; reply: ${await waitReply(id, `MK-D4${tag}a`)}`); show('start', id);
  fy(TREE, ['stop', id]); await sleep(5000); out(`  stop then resume -> ${fy(TREE, ['resume', id]).code}`); await sleep(16000);
  fy(TREE, ['send', id, `MK-D4${tag}b after resume`]); out(`  reply after resume: ${await waitReply(id, `MK-D4${tag}b`)}`); show('after stop + resume', id);
  out(`  Restart CLI -> ${fy(TREE, ['restart', id]).code}`); await sleep(20000);
  fy(TREE, ['send', id, `MK-D4${tag}c after restart`]); out(`  reply after restart: ${await waitReply(id, `MK-D4${tag}c`)}`); show('after Restart CLI', id);
}
// a per-ferret size at start (fy start --compact-at path = compactAt on POST /v1/ferrets) on the plain runtime
out('\n=== D4 own size on the ferret (compactAt 300k on POST /v1/ferrets, runtime cx-host)');
{
  const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'codex', mode: 'auto', runtime: 'cx-host', name: 'D4own', prompt: 'MK-D4Oa hi', compactAt: '300k' });
  out(`  start -> HTTP ${r.status} ${r.status >= 300 ? r.text.slice(0, 200) : ''}`);
  if (r.status < 300) { const id = String(r.json?.id); out(`  reply: ${await waitReply(id, 'MK-D4Oa')}`); show('own size, start', id); }
}
out('\nRP-CX4 DONE');
model.stop(true);
await stopDaemon('SIGTERM').catch(() => undefined);
process.exit(0);
