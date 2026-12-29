/** THROWAWAY RIG (never merged): whose voice a real call is read in, on a fast computer, one held to a processor, and one whose voice does not load. */
import { afterAll, beforeAll, describe, setDefaultTimeout, test } from 'bun:test';
import { chmod, mkdir, readdir, readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(6_000_000);
const DAEMON = process.env.FY_VOICE_E2E_FYD ?? '';
const LABEL = process.env.RIG_LABEL ?? '?';
const CASE = process.env.RIG_CASE ?? 'fast';
const SHOTS = process.env.RIG_SHOTS ?? '';
const CLIP = join(import.meta.dir, '../../../plugins/voice/tests/realworld/dev/speed-bench/clip-5s.wav');
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const out = (line: string): void => console.log(`ONE|${LABEL}|${line}`);

const script = (b64: string): string => `
(() => {
  const ctx = new AudioContext({ sampleRate: 16000 });
  const dest = ctx.createMediaStreamDestination();
  const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), c => c.charCodeAt(0));
  const long = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  navigator.mediaDevices.getUserMedia = async () => { window.__granted = true; return dest.stream.clone(); };
  const realQuery = navigator.permissions.query.bind(navigator.permissions);
  navigator.permissions.query = async d => d?.name === "microphone" ? { state: "granted" } : realQuery(d);
  const now = () => Math.round(performance.now());
  window.__computer = []; window.__device = []; window.__notes = [];
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) {
    if (!this.__mic && this.buffer) { const d = this.buffer.getChannelData(0); let top = 0; for (let i = 0; i < d.length; i += 7) top = Math.max(top, Math.abs(d[i])); if (top > 0.02) window.__computer.push([now(), Math.round(this.buffer.duration * 1000)]); }
    return start.apply(this, a);
  };
  window.__say = () => {
    void ctx.resume();
    const buffer = ctx.createBuffer(1, long.length, 16000); const data = buffer.getChannelData(0);
    for (let i = 0; i < long.length; i += 1) data[i] = long[i] / 32768;
    const source = ctx.createBufferSource(); source.__mic = true; source.buffer = buffer; source.connect(dest); source.start();
  };
  let queue = [], busy = null;
  const next = () => { if (busy || !queue.length) return; const u = busy = queue.shift(); u.t = setTimeout(() => { u.onstart?.(); if (u.volume > 0) window.__device.push([now(), u.text, u.voice?.name]); u.t = setTimeout(() => { busy = null; u.onend?.(); next(); }, 200 + u.text.split(' ').length * 280); }, 60); };
  class Utterance { constructor(text) { this.text = text; this.volume = 1; this.rate = 1; } }
  Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: Utterance, configurable: true });
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
    getVoices: () => [{ voiceURI: 'away', name: 'Google US English', lang: 'en-US', localService: false, default: true }, { voiceURI: 'own', name: 'Samantha', lang: 'en-US', localService: true, default: false }],
    // iOS: until something was spoken from inside a tap, words are taken and nothing is said, with no error.
    speak: u => { if (window.__needsTap && !window.__let) { if (navigator.userActivation.isActive && window.__pressed) window.__let = true; else { window.__swallowed = (window.__swallowed ?? 0) + 1; return; } } queue.push(u); next(); },
    cancel: () => { const all = [...(busy ? [busy] : []), ...queue]; queue = []; if (busy) clearTimeout(busy.t); busy = null; for (const u of all) u.onerror?.({ error: 'interrupted' }); },
  } });
  setInterval(() => { const n = document.querySelector('[data-voice-mode-device-reads]')?.textContent ?? ''; const last = window.__notes[window.__notes.length - 1]; if ((last?.[1] ?? '') !== n) window.__notes.push([now(), n]); }, 20);
})();`;

let world: World;
let browser: Browser;
const logs = async (what: RegExp): Promise<string[]> =>
  (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).split('\n').flatMap(l => {
    try { const j = JSON.parse(l) as { message: string; fields?: unknown }; return what.test(j.message) ? [`${j.message} ${JSON.stringify(j.fields ?? {})}`] : []; } catch { return []; }
  });

describe.skipIf(DAEMON === '')('one voice, always', () => {
  let page: Page;
  let bad = 0;
  const must = (name: string, ok: boolean, told: string): void => { if (!ok) bad += 1; out(`${ok ? 'OK' : 'WRONG'} ${name}: ${told}`); };
  beforeAll(async () => {
    world = await startWorld({ seed: 13, talk: true, board: false, daemonBinary: DAEMON });
    browser = await chromium.launch({
      executablePath: Bun.which('google-chrome') ?? Bun.which('chromium') ?? undefined,
      headless: true,
      args: ['--proxy-server=socks5://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'allow', permissions: ['microphone'] });
    const wav = new Uint8Array(await readFile(CLIP));
    await context.addInitScript({ content: script(Buffer.from(wav.slice(Buffer.from(wav).indexOf('data') + 8)).toString('base64')) });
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
  });
  afterAll(async () => { await browser?.close(); await world?.stop(); });

  const get = async (path: string): Promise<Record<string, unknown>> => JSON.parse((await world.adminCall('GET', path)).text) as Record<string, unknown>;
  const install = async (path: string): Promise<void> => {
    await world.adminCall('POST', `${path}/install`, {});
    for (const t = Date.now(); Date.now() - t < 900_000; await sleep(500)) { const v = await get(path); if (v.state === 'ready' || v.state === 'failed') return; }
  };
  const reply = async (): Promise<string> => JSON.stringify(await get('/v1/voice/reply-voice?detail=1&pace=1')).slice(0, 700);
  const button = () => page.locator('[data-voice-mode-start]').first();
  const heard = async () => await page.evaluate(() => { const w = window as unknown as { __computer: [number, number][]; __device: [number, string, string][]; __notes: [number, string][] }; return { computer: w.__computer.splice(0), device: w.__device.splice(0), notes: w.__notes.splice(0) }; });
  const shot = async (name: string): Promise<void> => {
    if (SHOTS === '') return;
    await mkdir(SHOTS, { recursive: true });
    for (const [width, height] of [[1280, 900], [390, 844]] as const) {
      await page.setViewportSize({ width, height }); await sleep(900);
      const chat = page.locator('[data-live-editor]').first();
      if (!(await chat.isVisible())) {
        const tabs = page.getByRole('tab');
        out(`${name} at ${width}: the chat is behind; tabs ${JSON.stringify(await tabs.allInnerTexts())}`);
        const own = tabs.filter({ hasText: 'Chat' }).first();
        await (await own.count() > 0 ? own : tabs.first()).click({ timeout: 5000 }).catch(e => out(`${name}: tab ${String(e).slice(0, 120)}`));
        await sleep(1200);
      }
      const seen = await page.evaluate(() => ['[data-live-editor]', '[data-voice-mode-start]', '[data-voice-mode-device-reads]', '[data-voice-mode-anyway]'].map(s => { const e = [...document.querySelectorAll<HTMLElement>(s)].find(n => n.getClientRects().length > 0); if (e === undefined) return `${s} not laid out`; const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return `${s} ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)} ${top !== null && (e.contains(top) || top.contains(e)) ? 'on top' : 'COVERED'}`; }));
      out(`${name} at ${width}: ${seen.join(' | ')}`);
      const tall = await page.evaluate(() => document.querySelector('[data-voice-mode-device-reads]')?.getBoundingClientRect().height ?? 0);
      must(`${name} at ${width}: the line is a line`, tall < (width === 390 ? 150 : 80), `${Math.round(tall)} px`);
      await page.screenshot({ path: join(SHOTS, `${LABEL}-${name}-${width}.png`) });
    }
    await page.setViewportSize({ width: 1280, height: 900 }); await sleep(300);
  };
  let turns = 0;
  const answer = async (words: number): Promise<void> => {
    await page.evaluate(() => (window as unknown as { __say: () => void }).__say());
    await sleep(9000);
    turns += 1;
    world.talk?.transcript.append([`<voice>Number ${turns}. I look at the page now.</voice>`]);
    await sleep(2500);
    world.talk?.transcript.append([`<voice>${Array.from({ length: words }, () => 'I run the tests again and tell you what I found.').join(' ')}</voice>`]);
    await sleep(4000 + words * 4500);
  };
  const call = async (name: string, inside: () => Promise<void>) => {
    await heard();
    const pressed = Date.now();
    await button().click();
    await page.waitForFunction(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').includes('Listening'), null, { timeout: 120_000 });
    out(`${name} | listening after ${Date.now() - pressed} ms`);
    await sleep(2500);
    out(`${name} | title: ${await button().getAttribute('title')}`);
    await inside();
    const h = await heard();
    out(`${name} | title at the end: ${await button().getAttribute('title')}`);
    await button().click(); await sleep(2500);
    out(`${name} | computer ${h.computer.length} sounds ${h.computer.reduce((a, [, ms]) => a + ms, 0)} ms | device ${JSON.stringify(h.device.map(([at, text, voice]) => [at, text.slice(0, 40), voice]))} | notes ${JSON.stringify(h.notes)}`);
    must(`${name}: one voice`, (h.computer.length === 0) !== (h.device.length === 0), `computer ${h.computer.length}, device ${h.device.length}`);
    return h;
  };

  /** Our own model files leave the disk cache: the next load is a cold one. */
  const cold = async (): Promise<void> => {
    const root = join(world.daemon.home, 'state', 'voice');
    for (const f of await readdir(root, { recursive: true, withFileTypes: true })) if (f.isFile()) Bun.spawnSync(['dd', `if=${join(f.parentPath, f.name)}`, 'iflag=nocache', 'count=0', 'status=none']);
    out('files are cold');
  };

  test('whose voice', async () => {
    await install('/v1/voice/engine'); await install('/v1/voice/reply-voice');
    out(`host=${hostname()} case=${CASE} engine=${JSON.stringify(await get('/v1/voice/engine')).slice(0, 260)}`);
    out(`REPLY VOICE ${await reply()}`);
    if (CASE === 'load' || CASE === 'tap') {
      const root = join(world.daemon.home, 'state', 'voice', 'models');
      for (const dir of (await readdir(root)).filter(d => d.startsWith('kokoro'))) for (const f of await readdir(join(root, dir))) if (/fp32|model|onnx/u.test(f)) { await chmod(join(root, dir, f), 0o000); out(`closed ${dir}/${f}`); }
    }
    await page.goto(chatUrl(world)); await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 }); await sleep(2500);
    if (CASE === 'fast') {
      const one = await call('fast', async () => { await answer(3); await answer(1); await shot('call'); });
      must('fast: the computer reads, no line about it', one.computer.length > 0 && one.notes.length === 0, `${one.notes.length} notes`);
    }
    if (CASE === 'tap') {
      const said = async (): Promise<number> => await page.getByText('Please fix the login redirect').count();
      const hear = page.locator('[data-voice-mode-hear-reply]');
      const one = await call('tap', async () => {
        await page.evaluate(() => { (window as unknown as { __needsTap: boolean }).__needsTap = true; });
        await answer(2);
        must('tap: nothing sounds, and the button stands', (await hear.count()) === 1, `swallowed ${await page.evaluate(() => (window as unknown as { __swallowed?: number }).__swallowed ?? 0)}, title ${await button().getAttribute('title')}`);
        await shot('tap');
        const before = await said();
        await page.evaluate(() => (window as unknown as { __say: () => void }).__say()); await sleep(9000);
        must('tap: what the person says into that silence reaches the ferret', (await said()) > before, `${before} > ${await said()}`);
        world.talk?.transcript.append(['<voice>Number 9. I look at the page now.</voice>']); await sleep(6000);
        must('tap: the button stands for the new answer', (await hear.count()) === 1, String(await hear.count()));
        await page.evaluate(() => { (window as unknown as { __pressed: boolean }).__pressed = true; });
        await hear.click(); await sleep(5000);
        must('tap: gone with the press', (await hear.count()) === 0, String(await hear.count()));
      });
      must('tap: the words were said by this device', one.device.some(([, text]) => text.includes('Number 9')), JSON.stringify(one.device));
    }
    if (CASE === 'two') {
      await sleep(80_000); await cold();
      const one = await call('two', async () => { await answer(3); });
      must('two: one voice, and the computer has it unless it is too slow', one.computer.length > 0 || one.notes.some(([, n]) => n.includes('too slow')), JSON.stringify(one.notes));
    }
    if (CASE === 'load') {
      const one = await call('load', async () => { await answer(2); await shot('call'); await answer(1); });
      must('load: this device reads every line', one.device.length >= 4 && one.notes.some(([, n]) => n.includes('did not start')), JSON.stringify(one.notes));
    }
    if (CASE === 'slow') {
      for (let n = 1; n <= 3 && (await get('/v1/voice/reply-voice?detail=1&pace=1')).tooSlow !== true; n += 1) { await call(`measuring ${n}`, async () => { await answer(6); }); out(`REPLY VOICE ${await reply()}`); }
      const one = await call('slow', async () => { await shot('line'); await answer(2); await answer(1); await sleep(6000); must('slow: the line went by itself', (await page.locator('[data-voice-mode-device-reads]').count()) === 0, String(await page.locator('[data-voice-mode-device-reads]').count())); });
      must('slow: this device reads every line, and says why', one.device.length >= 4 && one.notes.some(([, n]) => n.includes('too slow')), JSON.stringify(one.notes));
      const any = await call('anyway', async () => { await page.locator('[data-voice-mode-anyway]').click(); await sleep(6000); await answer(2); await shot('anyway'); });
      must('anyway: the computer reads', any.computer.length > 0 && any.device.length === 0, `${any.computer.length}`);
      const next = await call('next', async () => { await answer(1); });
      must('next: the choice holds, no line about it', next.computer.length > 0 && next.notes.length === 0, `${next.notes.length} notes`);
      await sleep(80_000); await cold();
      const late = await call('cold', async () => { await answer(1); });
      must('cold: the computer reads', late.computer.length > 0 && late.device.length === 0, `${late.computer.length}`);
    }
    out(`REPLY VOICE ${await reply()}`);
    for (const l of await logs(/^voice\.reply\.(pace|warm|ready|loaded)|^voice\.stream\.(ended|closed|counts)|load_failed/u)) out(`LOG ${l.slice(0, 420)}`);
    out(`END bad=${bad}`);
  });
});
