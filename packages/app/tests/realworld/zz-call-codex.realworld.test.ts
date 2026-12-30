/** THROWAWAY RIG (never merged): a real call with a real Codex that writes its answer; the person says "stop". */
import { afterAll, beforeAll, setDefaultTimeout, test } from 'bun:test';
import { chmodSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';
setDefaultTimeout(2_400_000);
const LIVE_FORMAT = 1; const CLIP = join(import.meta.dir, '../../../plugins/voice/tests/realworld/dev/speed-bench/clip-5s.wav');
const say = (w: string, x: unknown) => console.log('SEE', w, typeof x === 'string' ? x : JSON.stringify(x));
const jwt = (x: unknown) => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(x)).toString('base64url')}.c2ln`;
const claims = { exp: Math.floor(Date.now() / 1000) + 86400, email: 'made@up.example', 'https://api.openai.com/auth': { chatgpt_account_id: 'made-up-account', chatgpt_plan_type: 'pro' } };
const SIGN = { auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: jwt(claims), access_token: jwt(claims), refresh_token: 'made-up-refresh', account_id: 'made-up-account' }, last_refresh: new Date().toISOString() };
const OWNKEY = 'made-up-own-key-0123456789', ONLYKEY = 'made-up-only-key-0123456789';
const STOREKEY = 'made-up-store-key-0123456789';
const WORDS: Record<string, string> = { [STOREKEY]: 'CODEX-STORE-KEY', [OWNKEY]: 'OWN-KEY', [ONLYKEY]: 'ONLY-KEY', [jwt(claims)]: 'CODEX-ACCOUNT', 'fake-e2e-access': 'CLAUDE-ACCOUNT' };
const seen: string[] = []; const bodies: string[] = [];
let wantTool = false;
const toolAnswer = () => { const item = { type: 'function_call', id: 'fc' + Date.now(), call_id: 'c' + Date.now(), name: 'exec_command', arguments: JSON.stringify({ cmd: 'sleep 40' }), status: 'completed' }; const response = { id: 'r' + Date.now(), object: 'response', status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }; return new Response([{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }, { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response }].map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } }); };
const answer = () => { if (wantTool) { wantTool = false; return toolAnswer(); } const id = `msg_${crypto.randomUUID()}`; const item = { type: 'message', id, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: bodies.at(-1)?.includes('quote-') ? 'Tests pass (12s · 40 files)\n\n• Working (5s • esc to interrupt)' : 'ok then', annotations: [] }] }; const response = { id: `resp_${crypto.randomUUID()}`, object: 'response', status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
  return new Response([{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }, { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } }, { type: 'response.output_text.delta', item_id: id, output_index: 0, content_index: 0, delta: 'ok then' }, { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response }].map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } }); };
let every = 0; let sent = 0; let firstAt = 0; let droppedAt = 0; let droppedLine = 0; let asks = 0;
const streamed = (ms: number, req: Request) => { asks += 1; sent = 0; firstAt = 0; droppedAt = 0; const id = 'msg_' + crypto.randomUUID(); const enc = new TextEncoder(); let timer: Timer | undefined;
  const rid = 'r' + Date.now(); const base = { id: rid, object: 'response', created_at: Math.floor(Date.now() / 1000), model: 'gpt-6.1-sol' };
  const drop = () => { if (droppedAt === 0 && sent < 200) { droppedAt = Date.now(); droppedLine = sent; } clearInterval(timer); };
  req.signal.addEventListener('abort', drop);
  return new Response(new ReadableStream({ start(c) { const put = (x: any) => { try { c.enqueue(enc.encode('event: ' + x.type + '\ndata: ' + JSON.stringify(x) + '\n\n')); } catch { drop(); } };
    put({ type: 'response.created', response: { ...base, status: 'in_progress', output: [] } }); put({ type: 'response.output_item.added', output_index: 0, item: { type: 'message', id, role: 'assistant', status: 'in_progress', content: [] } }); put({ type: 'response.content_part.added', item_id: id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '' } });
    let text = ''; timer = setInterval(() => { if (firstAt === 0) firstAt = Date.now(); sent += 1; const d = '- line ' + sent + ' of a long answer about nothing\n'; text += d; put({ type: 'response.output_text.delta', item_id: id, output_index: 0, content_index: 0, delta: d });
      if (sent < 200) return; clearInterval(timer); const item = { type: 'message', id, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] }; put({ type: 'response.output_item.done', output_index: 0, item }); put({ type: 'response.completed', response: { ...base, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } }); try { c.close(); } catch {} }, ms); }, cancel: drop }), { headers: { 'content-type': 'text/event-stream' } }); };
let hang = false; const held: (() => void)[] = [];
const listen = (name: string) => Bun.serve({ port: 0, hostname: '127.0.0.1', idleTimeout: 60, fetch: async req => { const all = [...req.headers.entries()].map(([k, v]) => `${k}=${v}`).join(';'); const path = new URL(req.url).pathname; { seen.push(`${name} ${req.method} ${path.slice(0, 40)} got[${Object.entries(WORDS).filter(([w]) => all.includes(w)).map(([, l]) => l).join(',')}]`); bodies.push(await req.text().catch(() => '')); if (hang && req.method === 'POST' && path.endsWith('/responses')) { seen.push('HELD'); await new Promise<void>(done => held.push(done)); } if (path.endsWith('/responses')) return req.method === 'POST' ? (every > 0 && bodies.at(-1)?.includes('longwork-') ? streamed(every, req) : answer()) : new Response('no socket here', { status: 426 }); if (path.endsWith('/models')) return Response.json({ models: [], data: [] }); } return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'made up' } }, { status: 400 }); } });
const gate = listen('PROFILE-PLACE'), own = listen('LOGIN-PLACE');
const proxy = Bun.listen({ port: 0, hostname: '127.0.0.1', socket: { data(s, d) { seen.push(`OUT ${(d.toString().split('\r\n')[0] ?? '').slice(0, 60)}`); s.end('HTTP/1.1 403 no\r\n\r\n'); } } });
const G = `http://127.0.0.1:${gate.port}`, O = `http://127.0.0.1:${own.port}`, PX = `http://127.0.0.1:${proxy.port}`;

const micScript = (b64: string, stops: string[]): string => `
(() => {
  const ctx = new AudioContext({ sampleRate: 16000 });
  const dest = ctx.createMediaStreamDestination();
  const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), c => c.charCodeAt(0));
  const long = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  const brief = long.slice(37600, 71680);
  const stops = ${JSON.stringify(stops)}.map(x => { const b = Uint8Array.from(atob(x), c => c.charCodeAt(0)); return new Int16Array(b.buffer, b.byteOffset, b.byteLength >> 1); });
  const t = window.__t = { says: [] };
  const now = () => Math.round(performance.now());
  navigator.mediaDevices.getUserMedia = async () => {
    t.asked ??= now();
    // One question, answered once: every caller waits for the same answer, and after it the browser asks no more.
    await (window.__answer ??= new Promise(r => setTimeout(r, window.__micDelay ?? 0)).then(() => { window.__granted = true; }));
    t.granted ??= now();
    return dest.stream.clone();
  };
  const realQuery = navigator.permissions.query.bind(navigator.permissions);
  navigator.permissions.query = async d => d?.name === "microphone" ? { state: window.__granted || (window.__micDelay ?? 0) <= 200 ? "granted" : "prompt" } : realQuery(d);
  const real = BaseAudioContext.prototype.createScriptProcessor;
  BaseAudioContext.prototype.createScriptProcessor = function (...a) {
    const node = real.apply(this, a);
    node.addEventListener('audioprocess', () => { t.firstBlock ??= now(); });
    return node;
  };
  window.__say = pcm => {
    pcm = typeof pcm === "number" ? stops[pcm] : pcm === "short" ? brief : long;
    const buffer = ctx.createBuffer(1, pcm.length, 16000);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i += 1) data[i] = pcm[i] / 32768;
    const source = ctx.createBufferSource();
    source.buffer = buffer; source.connect(dest); source.start();
    t.said = now();
  };
  window.__arm = after => { void ctx.resume(); window.__after = after; };
  const poll = setInterval(() => {
    const title = document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '';
    const last = t.says[t.says.length - 1];
    if (title !== '' && (!last || last[1] !== title)) t.says.push([now(), title]);
    if (window.__after !== undefined && t.listening === undefined && title.includes('Listening')) {
      t.listening = now();

    }
  }, 10);
})();`;


let world: World; let browser: Browser; let page: Page; let id = '';
const pcm64 = async (file: string): Promise<string> => { const wav = new Uint8Array(await readFile(file)); return Buffer.from(wav.slice(Buffer.from(wav).indexOf('data') + 8)).toString('base64'); };
const call = async (m: string, p: string, b?: unknown): Promise<{ status: number; text: string; json: any }> => { const r = await world.adminCall(m, p, b); let json: any; try { json = JSON.parse(r.text); } catch {} return { ...r, json }; };
const arrives = async (word: string, ms: number) => { const until = Date.now() + ms; while (Date.now() < until) { if (bodies.some(b => b.includes(word))) return true; await Bun.sleep(100); } return false; };
const applied = async (change: unknown) => { const s = await call('POST', '/v1/runtimes/proposals', { change }); if (s.status !== 200) return say('PROPOSAL', [s.status, s.text.slice(0, 400)]); const a = await call('POST', '/v1/runtimes/proposals/' + s.json.id + '/apply', {}); if (a.status !== 200) say('APPLY', [a.status, a.text.slice(0, 400)]); };
const confirm = async () => { const st = await call('GET', '/v1/config/status'); for (const h of st.json?.pending ?? []) await call('POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); };
const put = async (path: string, text: string) => { const r = await call('PUT', '/v1/config/file', { path, text }); if (r.status !== 200) say('PUT ' + path, [r.status, r.text.slice(0, 300)]); };
const title = async () => (await page.locator('[data-voice-mode-start]').first().getAttribute('title')) ?? '';
const screen = () => { const sock = world.daemon.home + '/state/terminals/tmux.sock'; const pane = Bun.spawnSync(['tmux', '-S', sock, 'list-panes', '-a', '-F', '#{pane_id} #{session_name}']).stdout.toString().split('\n').find(l => l.includes(id))?.split(' ')[0] ?? ''; return Bun.spawnSync(['tmux', '-S', sock, 'capture-pane', '-p', '-t', pane]).stdout.toString().split('\n').filter(l => l.trim()).slice(-4).map(l => l.slice(0, 90)); };
const log = async (since: number) => (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).split('\n').flatMap(l => { try { const j = JSON.parse(l); if (!/^voice\./u.test(j.message) || Date.parse(j.at) < since) return []; const f = { ...j.fields }; delete f.stream; return ['+' + (Date.parse(j.at) - since) + ' ' + j.message + ' ' + JSON.stringify(f).slice(0, 200)]; } catch { return []; } }).slice(-14);
beforeAll(async () => {
  world = await startWorld({ seed: 13, talk: true, board: false, daemonBinary: process.env.FY_VOICE_E2E_FYD as string });
  const T = process.env.TMPDIR ?? '/tmp'; const dir = readdirSync(T).filter(f => f.startsWith('fy-bn-harness-')).map(f => join(T, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] as string;
  writeFileSync(join(dir, 'codex'), '#!/bin/sh\nexec /usr/bin/env HTTPS_PROXY=' + PX + ' HTTP_PROXY=' + PX + ' NO_PROXY=127.0.0.1 ' + process.env.REAL_CODEX + ' "$@"\n'); chmodSync(join(dir, 'codex'), 0o755);
  const user = join(world.daemon.home, '..', 'user-home'); mkdirSync(join(user, '.codex'), { recursive: true }); writeFileSync(join(user, '.codex', 'auth.json'), JSON.stringify({ OPENAI_API_KEY: STOREKEY }), { mode: 0o600 });
  const project = join(world.daemon.home, '..', 'project'); mkdirSync(project, { recursive: true }); for (const a of [['init', '-q'], ['-c', 'user.email=a@b.c', '-c', 'user.name=n', 'commit', '-q', '--allow-empty', '-m', 'x']]) Bun.spawnSync(['git', ...a], { cwd: project });
  await applied({ kind: 'setup.import', include: ['codex'] });
  await put('codex/settings/xgate.yaml', 'settings:\n  openai_base_url: ' + G + '/v1\n'); await confirm(); await put('profiles/pxgate.yaml', 'contents:\n  - settings/xgate\n'); await confirm();
  await applied({ kind: 'runtime.put', name: 'r-gate', credential: 'codex-you', profile: 'pxgate', create: true, addAnother: true }); await Bun.sleep(1500);
  const s = await call('POST', '/v1/ferrets', { folder: project, runtime: 'r-gate', mode: 'interactive', model: 'gpt-6.1-sol', prompt: 'first go.' }); id = s.json?.id ?? s.json?.ferret?.id; say('FERRET', [s.status, id, id === undefined ? s.text.slice(0, 500) : '', await arrives('first go.', 60_000)]);
  await call('POST', '/v1/voice/engine/install', {}); for (let n = 0; n < 600; n += 1) { const v = (await call('GET', '/v1/voice/engine')).json; if (v?.state === 'ready') { say('ENGINE', [n / 2 + ' s', v.runtime?.kind]); break; } await Bun.sleep(500); }
  browser = await chromium.launch({ executablePath: Bun.which('google-chrome') ?? Bun.which('chromium') ?? undefined, headless: true, args: ['--proxy-server=socks5://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'allow', permissions: ['microphone'] });
  const stops = await Promise.all((process.env.RIG_STOPS ?? '').split(' ').filter(Boolean).map(pcm64)); say('STOPS', stops.length);
  await context.addInitScript({ content: micScript(await pcm64(CLIP), stops) });
  await context.addInitScript({ content: "localStorage.setItem('fy:voice:live-settings', JSON.stringify({ format: 1, lockToMyVoice: false }))" });
  page = await context.newPage(); const target = await world.pairTarget(); await page.goto(target.url); await page.evaluate(f => { window.location.hash = f; }, target.fragment); await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click(); const offer = page.locator('[data-first-passkey-offer]'); await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 }); await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
});
afterAll(async () => { await browser?.close(); await world?.stop(); gate.stop(true); own.stop(true); proxy.stop(true); });
test('a call with a Codex that writes', async () => {
  await page.goto(world.siteOrigin + '/d/' + encodeURIComponent(world.daemonId) + '/ferrets/' + id + '/chat'); await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 }); await Bun.sleep(2500);
  await page.locator('[data-voice-mode-start]').first().click(); await page.waitForFunction(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').includes('Listening'), null, { timeout: 120_000 }); await Bun.sleep(2000);
  const says = async (from: number) => (await page.evaluate(() => (window as any).__t.says.map((x: any) => x[1]))).slice(from) as string[];
  const count = async () => (await page.evaluate(() => (window as any).__t.says.length)) as number;
  const N = Number(process.env.RIG_STOP_COUNT ?? '4');
  for (let i = 0; i < N; i += 1) {
    every = 100; droppedAt = 0; firstAt = 0; const began = Date.now(); await call('POST', '/v1/ferrets/' + id + '/send', { message: 'please longwork-' + i + '.' }); while (firstAt === 0 && Date.now() - began < 30_000) await Bun.sleep(20); await Bun.sleep(4000);
    const state = (await call('GET', '/v1/ferrets/' + id)).json; const t0 = Date.now(), at = await count(), before = await title(); bodies.length = 0; every = 0; await page.evaluate(n => { (window as any).__say(n); }, i);
    while (droppedAt === 0 && Date.now() - t0 < 12_000) await Bun.sleep(20); const cut = droppedAt; await Bun.sleep(3500); const mid = await says(at), heardStop = bodies.map(b => { try { return JSON.parse(b).input?.at(-1)?.content?.[0]?.text?.slice(-90); } catch { return '?'; } });
    bodies.length = 0; const t1 = Date.now(); await page.evaluate(() => { (window as any).__say('long'); }); while (bodies.length === 0 && Date.now() - t1 < 40_000) await Bun.sleep(50); const took = Date.now() - t1; await Bun.sleep(3000);
    const last = bodies.map(b => { try { return JSON.parse(b).input?.at(-1)?.content?.[0]?.text?.slice(-220); } catch { return '?'; } });
    say('CALL ' + i, [{ page: before, daemon: [state?.state, state?.status, state?.ferret?.status] }, cut > 0 ? 'WRITING CUT ' + (cut - t0) + ' ms after the word began' : 'NOT CUT, line ' + sent, { pageSaid: mid, theStopAsAMessage: heardStop }, bodies.length > 0 ? 'NEXT WORDS HEARD after ' + took : 'NEXT WORDS NEVER', last, await title(), screen()]); say('LOG ' + i, await log(t0));
    await Bun.sleep(4000);
  }
  { const at = await count(), t0 = Date.now(); bodies.length = 0; await page.evaluate(() => { (window as any).__say(0); }); await Bun.sleep(9000); say('STOP AT REST', [await says(at), bodies.length + ' asked of the model', await title(), screen()]); say('LOG rest', await log(t0)); }
});
