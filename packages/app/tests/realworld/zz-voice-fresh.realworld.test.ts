/** THROWAWAY RIG (never merged): when does the page say "Listening", when does the microphone really deliver sound, and what arrives of a clip said N s after "Listening". */
import { afterAll, beforeAll, describe, setDefaultTimeout, test } from 'bun:test';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(6_000_000);
const MODELS = process.env.FY_VOICE_E2E_MODELS ?? '';
const DAEMON = process.env.FY_VOICE_E2E_FYD ?? '';
const IDLE_FILE = process.env.RIG_IDLE_FILE ?? '';
const REPEATS = Number(process.env.RIG_REPEATS ?? '3');
const LABEL = process.env.RIG_LABEL ?? '?';
const CLIP = join(import.meta.dir, '../../../plugins/voice/tests/realworld/dev/speed-bench/clip-5s.wav');
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const out = (line: string): void => console.log(`SMALL|${LABEL}|${line}`);

const micScript = (b64: string): string => `
(() => {
  const ctx = new AudioContext({ sampleRate: 16000 });
  const dest = ctx.createMediaStreamDestination();
  const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), c => c.charCodeAt(0));
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  const t = window.__t = { says: [] };
  const now = () => Math.round(performance.now());
  navigator.mediaDevices.getUserMedia = async () => {
    t.asked ??= now();
    // One question, answered once: every caller waits for the same answer, and after it the browser asks no more.
    await (window.__answer ??= new Promise(r => setTimeout(r, window.__micDelay ?? 0)).then(() => { window.__granted = true; }));
    t.granted ??= now();
    return dest.stream;
  };
  const realQuery = navigator.permissions.query.bind(navigator.permissions);
  navigator.permissions.query = async d => d?.name === "microphone" ? { state: window.__granted || (window.__micDelay ?? 0) <= 200 ? "granted" : "prompt" } : realQuery(d);
  const real = BaseAudioContext.prototype.createScriptProcessor;
  BaseAudioContext.prototype.createScriptProcessor = function (...a) {
    const node = real.apply(this, a);
    node.addEventListener('audioprocess', () => { t.firstBlock ??= now(); });
    return node;
  };
  const say = () => {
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
      setTimeout(say, window.__after);
    }
  }, 10);
})();`;

let world: World;
let browser: Browser;
const transcript = async (): Promise<string> => await readFile(world.talk?.transcript.file() as string, 'utf8').catch(() => '');
const usersIn = (raw: string): string[] =>
  raw.split('\n').flatMap(l => { try { const j = JSON.parse(l) as { type?: string; message?: { content?: unknown } }; if (j.type !== 'user') return []; const c = j.message?.content; return [typeof c === 'string' ? c : JSON.stringify(c)]; } catch { return []; } });
const logSince = async (since: number): Promise<string> =>
  (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).split('\n')
    .flatMap(l => { try { const j = JSON.parse(l) as { at: string; message: string; fields?: Record<string, unknown> }; if (!/^voice\./u.test(j.message) || Date.parse(j.at) < since) return []; const f = { ...j.fields }; delete f.stream; return [`+${((Date.parse(j.at) - since) / 1000).toFixed(1)} ${j.message.slice(6)} ${JSON.stringify(f).replace(/"/gu, '').slice(0, 120)}`]; } catch { return []; } })
    .slice(-14).join(' ¦ ');

describe.skipIf(DAEMON === '')('listening against the microphone', () => {
  let page: Page;
  beforeAll(async () => {
    world = await startWorld({ seed: 13, talk: true, board: false, daemonBinary: DAEMON });
    browser = await chromium.launch({
      executablePath: Bun.which('google-chrome') ?? Bun.which('chromium') ?? undefined,
      headless: true,
      args: ['--proxy-server=socks5://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'allow', permissions: ['microphone'] });
    const wav = new Uint8Array(await readFile(CLIP));
    await context.addInitScript({ content: micScript(Buffer.from(wav.slice(Buffer.from(wav).indexOf('data') + 8)).toString('base64')) });
    page = await context.newPage();
    const target = await world.pairTarget();
    await page.goto(target.url);
    await page.evaluate(f => { window.location.hash = f; }, target.fragment);
    await pageSettled(page);
    await page.getByRole('button', { name: 'Connect' }).click();
    const offer = page.locator('[data-first-passkey-offer]');
    await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
    if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
    await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, { timeout: 240_000, polling: 500 });
    out(`host=${hostname()} engine=${(await world.adminCall('GET', '/v1/voice/engine')).text.slice(0, 420)}`);
  });
  afterAll(async () => {
    await browser?.close();
    await world?.stop();
  });

  const trial = async (n: string, cold: boolean, micDelay: number, after: number): Promise<void> => {
    try {
      await writeFile(IDLE_FILE, cold ? '3000' : '600000');
      if (cold) { await page.goto('about:blank'); await sleep(9000); }
      await page.goto(chatUrl(world));
      await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
      await sleep(cold ? 2500 : 1500);
      await page.evaluate(([d, a]) => { const w = window as unknown as { __micDelay: number; __arm: (x: number) => void }; w.__micDelay = d as number; w.__arm(a as number); }, [micDelay, after]);
      const before = (await transcript()).length;
      const t0 = Date.now();
      const clicked = await page.evaluate(() => performance.now());
      await page.locator('[data-voice-mode-start]').first().click();
      const limit = Date.now() + 60_000 + micDelay;
      let arrived: string[] = [];
      let settled = 0;
      while (Date.now() < limit) {
        const now = usersIn((await transcript()).slice(before));
        if (now.length !== arrived.length) { arrived = now; settled = Date.now(); }
        const said = await page.evaluate(() => { const t = (window as unknown as { __t: { said?: number } }).__t; return t.said === undefined ? -1 : performance.now() - t.said; });
        if (said > 13_000 && settled > 0 && Date.now() - settled > 4000) break;
        if (said > 28_000) break;
        await sleep(300);
      }
      const t = await page.evaluate(() => (window as unknown as { __t: Record<string, unknown> & { says: [number, string][] } }).__t);
      const rel = (x: unknown): string => (typeof x === 'number' ? String(Math.round(x - clicked)) : 'none');
      const line = `n=${n}|${cold ? 'cold' : 'warm'}|allow=${micDelay}|say=+${after}|listening=${rel(t.listening)}|asked=${rel(t.asked)}|granted=${rel(t.granted)}|sound=${rel(t.firstBlock)}|DEAF=${typeof t.firstBlock === 'number' && typeof t.listening === 'number' ? Math.max(0, t.firstBlock - t.listening) : 'none'}|said=${rel(t.said)}|ARRIVED=${JSON.stringify(arrived.map(a => a.slice(0, 120)))}|load=${readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 2).join('/')}|SCREEN=${t.says.map(s => `${rel(s[0])}:${s[1].slice(0, 34)}`).slice(0, 9).join('~')}|LOG ${await logSince(t0)}`;
      await appendFile('/tmp/fy-small-trials.txt', `${line}\n`);
      out(line);
      if (arrived.length > 0) { world.talk?.transcript.append(['<voice>Okay.</voice>']); await sleep(2500); }
    } catch (error) { out(`n=${n}|ERROR ${String(error).slice(0, 200)}`); }
  };

  const engineLines = async (): Promise<string> => (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).split('\n').filter(l => /voice\.engine\.|voice host/u.test(l)).map(l => { const j = JSON.parse(l) as { at: string; message: string; fields?: unknown }; return j.at.slice(11, 23) + ' ' + j.message.slice(0, 60) + ' ' + JSON.stringify(j.fields ?? {}); }).join('\n   ');
  const files = async (): Promise<string> => (await Bun.$`find ${join(world.daemon.home, 'state', 'voice', 'models')} -type f -printf '%P %s\n'`.nothrow().text()).trim().split('\n').sort().join(' ¦ ');
  test('fresh install, then one sentence', async () => {
    out('BEFORE files: ' + (await files()));
    const t0 = Date.now();
    const pressed = await world.adminCall('POST', '/v1/voice/engine/install', {});
    out('INSTALL pressed: ' + pressed.status);
    let view = '';
    for (;;) { await sleep(1000); view = (await world.adminCall('GET', '/v1/voice/engine')).text; if (!view.includes('"installing"') || Date.now() - t0 > 900_000) break; }
    out('ENDED after ' + Math.round((Date.now() - t0) / 1000) + ' s: ' + view.slice(0, 900));
    out('FILES: ' + (await files()));
    out('ENGINE LOG:\n   ' + (await engineLines()));
    await trial('first-sentence', false, 0, 1000);
    const had = await files();
    const t1 = Date.now();
    out("AGAIN pressed, native ready: " + (await world.adminCall("POST", "/v1/voice/engine/install", {})).status);
    for (;;) { await sleep(1000); view = (await world.adminCall("GET", "/v1/voice/engine")).text; if (!view.includes("\"installing\"") || Date.now() - t1 > 900_000) break; }
    const j = JSON.parse(view) as { state: string; runtime?: unknown; failure?: unknown };
    out("AGAIN ended after " + Math.round((Date.now() - t1) / 1000) + " s: " + JSON.stringify({ state: j.state, runtime: j.runtime, failure: j.failure }).slice(0, 900));
    const has = (await files()).split(" ¦ ");
    out("AGAIN lost files: " + had.split(" ¦ ").filter(x => !has.includes(x)).join(", ") + " | new: " + has.filter(x => !had.includes(x)).join(", "));
    await trial("after-again", false, 0, 1000);
    out('ENGINE LOG after the sentence:\n   ' + (await engineLines()).split('\n').slice(-6).join('\n'));
  });
  test.skip('grid', async () => {
    await trial('warmup', false, 0, 1000);
    for (let r = 0; r < REPEATS; r += 1) {
      for (const allow of [200, 3000, 8000]) for (const after of [0, 1000]) await trial(String(r), false, allow, after);
      for (const allow of [200, 3000]) for (const after of [0, 1000]) await trial(String(r), true, allow, after);
    }
  });
});
