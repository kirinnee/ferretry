/**
 * rp-cx3.ts — V3 for CODEX: a rule in a profile that a Codex runtime uses reaches the Codex ferret ONCE at start, once after resume, once in a helper on the same runtime.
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
out(`##### RP-CX3 build ${cbin.split('/').pop()}; Codex ${Bun.spawnSync([codexBinary, '--version'], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString().trim()}; made-up model; no login`);
const up = await startDaemon('rpcx3', TREE);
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
const y = (t: string, extra = ''): string => extra + 'text: ' + JSON.stringify(t) + '\n';
out('  ' + await cfg('instructions/rule-a.yaml', y('PERSON-RULE-A first words END-A')));
out('  ' + await cfg('instructions/rule-c.yaml', y('PERSON-RULE-A first words END-A')) + ' (same text: once)');
out('  ' + await cfg('instructions/rule-b.yaml', y('PERSON-RULE-B CODEXONLY-RULE answer in rhymes', 'harness: codex\n')) + ' (Codex-only item: must reach Codex ONCE)');
out('  ' + await cfg('instructions/rule-d.yaml', y('PERSON-RULE-D CLAUDEONLY-RULE', 'harness: claude\n')) + ' (Claude-only item: must NOT reach Codex)');
out('  ' + await cfg('profiles/rp3.yaml', `contents:\n  - profile/${baseProfile}\n  - instructions/rule-a\n  - instructions/rule-b\n  - instructions/rule-c\n  - instructions/rule-d\n`));
out('  ' + await cfg('runtimes/cx-rules.yaml', `login: ${loginOf}\nprofile: rp3\n`));
await sleep(3000);
const find = (id: string): string[] => Bun.spawnSync(['find', HOME, '-name', 'AGENTS.md', '-path', '*agent-homes*' + id + '*'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString().split('\n').filter(l => l !== '');
const show = (label: string, id: string): void => {
  const files = find(id); const text = files.map(f => readFileSync(f, 'utf8')).join('\n');
  const last = reqs[reqs.length - 1];
  out(`  [${label}] AGENTS.md files of the ferret (${files.length}: ${files.map(f => f.split('/').slice(-3).join('/')).join(' ')}; ${text.length} bytes): rule-a words x${countIn(text, 'first words')}, Codex-only item x${countIn(text, 'CODEXONLY-RULE')}, Claude-only item x${countIn(text, 'CLAUDEONLY-RULE')}; the made-up server's LAST request (any ferret): first-words x${last?.first}, Codex-only x${last?.codexOnly}`);
};
const waitReply = async (id: string, mk: string): Promise<boolean> => { for (let i = 0; i < 90; i++) { if (fy(TREE, ['transcript', id, '--json', '--limit', '80']).out.includes(`REPLY(${mk})`)) return true; await sleep(1000); } return false; };
const start = async (name: string, prompt: string, extra: Record<string, unknown> = {}): Promise<string> => { for (let i = 0; i < 4; i++) { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'codex', mode: 'auto', runtime: 'cx-rules', name, prompt, ...extra }); if (r.status < 300) return String(r.json?.id ?? ''); out(`  start refused: HTTP ${r.status} ${r.text.slice(0, 160)}`); await sleep(6000); } return ''; };
const asked = (mk: string): string => `server saw ${reqs.filter(r => r.prompt === mk).length} request(s) for ${mk}, first-words per request [${reqs.filter(r => r.prompt === mk).map(r => r.first).join(',')}], Codex-only per request [${reqs.filter(r => r.prompt === mk).map(r => r.codexOnly).join(',')}]`;
await sleep(14000);
out('\n=== V3 for CODEX: profile rule in a Codex ferret');
const id = await start('CX3', 'MK-CXa hi'); out(`  ferret ${id} on runtime cx-rules; reply: ${await waitReply(id, 'MK-CXa')}`); show('start', id); out('  ' + asked('MK-CXa'));
fy(TREE, ['stop', id]); await sleep(5000); const rs = fy(TREE, ['resume', id]); out(`  stop then resume -> ${rs.code}`); await sleep(16000);
out('  ' + fy(TREE, ['send', id, 'MK-CXb after resume']).code + ' sent; reply: ' + await waitReply(id, 'MK-CXb')); show('after stop + resume', id); out('  ' + asked('MK-CXb'));
const rr = fy(TREE, ['restart', id]); out(`  Restart CLI -> ${rr.code}`); await sleep(20000);
out('  ' + fy(TREE, ['send', id, 'MK-CXc after restart']).code + ' sent; reply: ' + await waitReply(id, 'MK-CXc')); show('after Restart CLI', id); out('  ' + asked('MK-CXc'));
const hid = await start('CX3-helper', 'MK-CXh hi', { parent: id }); out(`  helper ${hid} on the same runtime; reply: ${await waitReply(hid, 'MK-CXh')}`); show('helper', hid); out('  ' + asked('MK-CXh'));
out('\nRP-CX3 DONE');
model.stop(true);
await stopDaemon('SIGTERM').catch(() => undefined);
process.exit(0);
