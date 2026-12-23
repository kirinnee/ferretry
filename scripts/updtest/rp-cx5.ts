/**
 * rp-cx5.ts — 4621: Ferretry rules in the Codex request (new ferret, helper, pre-swap ferret then ONE Restart CLI, owner profile rule beside).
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
const bodies: { at: number; prompt: string; text: string }[] = [];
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
    bodies.push({ at: Date.now(), prompt: mk, text });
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
out(`##### RP-CX5 build ${cbin.split('/').pop()}; Codex ${Bun.spawnSync([codexBinary, '--version'], { stdout: 'pipe', stderr: 'pipe' }).stdout.toString().trim()}; made-up model; no login`);
const up = await startDaemon('rpcx5', TREE);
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
const NEW = process.env.UT_CBIN as string; const OLD = process.env.UT_CBIN_RED as string;
out(`old build ${OLD.split('/').pop()?.slice(0, 12)}  ->  new build ${NEW.split('/').pop()?.slice(0, 12)}`);
const ownerRule = 'OWNER-RULE-Z own words END-Z';
await stopDaemon('SIGTERM'); process.env.UT_CBIN = OLD;
const upO = await startDaemon('r4621old', TREE); out(`OLD daemon ready=${upO.ready}`); await sleep(14000);
out('  ' + await cfg('instructions/rule-z.yaml', 'text: ' + JSON.stringify(ownerRule) + '\n'));
out('  ' + await cfg('profiles/rpz.yaml', `contents:\n  - profile/${baseProfile}\n  - instructions/rule-z\n`));
out('  ' + await cfg('runtimes/cx-z.yaml', `login: ${loginOf}\nprofile: rpz\n`));
await sleep(3000);
const fileOf = (id: string): string => { const p = join(HOME, 'state/codex/agent-homes', id, 'AGENTS.md'); return existsSync(p) ? readFileSync(p, 'utf8') : ''; };
const heads = (id: string): string[] => fileOf(id).split('\n').filter(l => /^#{1,2} /.test(l)).map(l => l.replace(/^#+ /, '').trim());
const PHR = ['Ferretry tools: you drive terminals', 'Ferretry settings: this machine', 'Sub-ferret: you were started by a lead ferret'];
const phr = (label: string, mk: string): void => { const bs = bodies.filter(x => x.prompt === mk); const b = bs[bs.length - 1]; out(`  [${label}] lost rules in the request (${bs.length} request(s) for ${mk}): ${b === undefined ? 'NOT LOOKED AT' : PHR.map(p => p.slice(0, 22) + '=' + countIn(b.text, p)).join(' | ')}`); };
const secs = (label: string, id: string, mk: string, hs: string[]): void => {
  const b = [...bodies].reverse().find(x => x.prompt === mk);
  if (b === undefined) { out(`  [${label}] NOT LOOKED AT: no request carrying ${mk}`); return; }
  const per = hs.map(h => `${h.slice(0, 26)}=${countIn(b.text, '# ' + h)}`).join(' | ');
  out(`  [${label}] request sections (${hs.length} headings of the ferret file): ${per} || owner rule x${countIn(b.text, 'OWNER-RULE-Z')} || file ${fileOf(id).length} bytes, owner rule x${countIn(fileOf(id), 'OWNER-RULE-Z')}`);
};
const waitReply = async (id: string, mk: string): Promise<boolean> => { for (let i = 0; i < 90; i++) { if (fy(TREE, ['transcript', id, '--json', '--limit', '80']).out.includes(`REPLY(${mk})`)) return true; await sleep(1000); } return false; };
const start = async (name: string, prompt: string, runtime: string, extra: Record<string, unknown> = {}): Promise<string> => { for (let i = 0; i < 3; i++) { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'codex', mode: 'auto', runtime, name, prompt, ...extra }); if (r.status < 300) return String(r.json?.id ?? ''); out(`  start refused: HTTP ${r.status} ${r.text.slice(0, 200)}`); await sleep(6000); } return ''; };
const pre = await start('P4621', 'MK-P1 hi', 'cx-z'); out(`PRE-SWAP ferret ${pre} on the OLD build; reply ${await waitReply(pre, 'MK-P1')}`); const hsOld = heads(pre); secs('old build, new ferret', pre, 'MK-P1', hsOld);
await stopDaemon('SIGTERM'); process.env.UT_CBIN = NEW; const t0 = Date.now();
const upN = await startDaemon('r4621new', TREE); out(`SWAPPED: new daemon ready=${upN.ready} after ${((Date.now() - t0) / 1000).toFixed(1)} s`); await sleep(14000);
out('  send -> ' + fy(TREE, ['send', pre, 'MK-P2 after swap, no restart']).code); out(`  pre-swap ferret answers without a restart: ${await waitReply(pre, 'MK-P2')}; requests for that message: ${bodies.filter(x => x.prompt === 'MK-P2').length}`); secs('pre-swap ferret, after the swap, no restart', pre, 'MK-P2', hsOld);
out(`  Restart CLI -> ${fy(TREE, ['restart', pre]).code}`); await sleep(22000);
out('  send -> ' + fy(TREE, ['send', pre, 'MK-P3 after restart']).code); out(`  answers after ONE Restart CLI: ${await waitReply(pre, 'MK-P3')}`); const hsNew = heads(pre); out(`  headings now in the ferret file: ${hsNew.length} (before ${hsOld.length}): ${JSON.stringify(hsNew.map(h => h.slice(0, 30)))}`); secs('pre-swap ferret after ONE Restart CLI', pre, 'MK-P3', hsNew); phr('pre-swap ferret after ONE Restart CLI', 'MK-P3'); phr('pre-swap ferret before restart (after swap)', 'MK-P2');
const nw = await start('N4621', 'MK-N1 hi', 'cx-z'); out(`NEW ferret ${nw}; reply ${await waitReply(nw, 'MK-N1')}; requests naming its first message: ${bodies.filter(x => x.prompt === 'MK-N1').length}`); secs('new ferret', nw, 'MK-N1', heads(nw)); phr('new ferret', 'MK-N1');
const hid = await start('H4621', 'MK-H1 hi', 'cx-z', { parent: nw }); if (hid !== '') { out(`helper ${hid} reply ${await waitReply(hid, 'MK-H1')}`); secs('helper', hid, 'MK-H1', heads(hid)); phr('helper', 'MK-H1'); }
out('\nRP-CX5 DONE');
model.stop(true);
await stopDaemon('SIGTERM').catch(() => undefined);
process.exit(0);
