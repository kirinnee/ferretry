/** THROWAWAY RIG (never merged): when does the page say "Listening", when does the microphone really deliver sound, and what arrives of a clip said N s after "Listening". */
import { afterAll, beforeAll, describe, setDefaultTimeout, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(6_000_000);
const DAEMON = process.env.FY_VOICE_E2E_FYD ?? '';
const IDLE_FILE = process.env.RIG_IDLE_FILE ?? '';
const REPEATS = Number(process.env.RIG_REPEATS ?? '3');
const LIVE_FORMAT = 1;
const LABEL = process.env.RIG_LABEL ?? '?';
const CLIP = join(import.meta.dir, '../../../plugins/voice/tests/realworld/dev/speed-bench/clip-5s.wav');
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const out = (line: string): void => console.log(`REALDL|${LABEL}|${line}`);


const micScript = (b64: string): string => `
(() => {
  const ctx = new AudioContext({ sampleRate: 16000 });
  const dest = ctx.createMediaStreamDestination();
  const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), c => c.charCodeAt(0));
  const long = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  const brief = long.slice(37600, 71680);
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
    pcm = pcm === "short" ? brief : long;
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
    await context.addInitScript({ content: `localStorage.setItem('fy:voice:live-settings', JSON.stringify({ format: ${LIVE_FORMAT}, lockToMyVoice: true }))` });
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


  let bad = 0;
  const must = (name: string, ok: boolean, told: string): void => { if (!ok) bad += 1; out((ok ? 'OK ' : 'WRONG ') + name + ': ' + told); };
  type View = { state?: string; stopWords?: { state: string } };
  const view = async (): Promise<View> => JSON.parse((await world.adminCall('GET', '/v1/voice/engine?detail=1&stopWords=1')).text) as View;
  const files = async (): Promise<string[]> => (await Bun.$`find ${world.daemon.home} -type f -path "*kws-zipformer*"`.nothrow().text()).split('\n').filter(Boolean).sort();
  const sums = async (): Promise<string[]> => { const all: string[] = []; for (const f of await files()) all.push(new Bun.CryptoHasher('sha256').update(await readFile(f)).digest('hex').slice(0, 12) + ' ' + f.split('/').at(-1)); return all; };
  const PINS = ['1e721676515b', 'f61ebd3eed37', 'eae9da0c7e1e', 'fd2ded4050a5', 'b1740c4925d7'];
  const pinned = (got: readonly string[]): boolean => PINS.every(p => got.some(g => g.startsWith(p)));
  const row = () => page.locator('[data-voice-engine]').first();
  const note = async (): Promise<string> => { const n = page.locator('[data-voice-stop-words]'); return (await n.count()) === 0 ? 'none' : ((await n.first().getAttribute('data-voice-stop-words')) ?? '?'); };
  const shot = async (name: string): Promise<void> => { const dir = process.env.RIG_SHOTS ?? ''; if (dir !== '') await row().screenshot({ path: dir + '/' + name + '.png' }).catch(e => out('no shot ' + String(e).slice(0, 120))); };

  test('the stop words really arrive, and come back by the button on the page', async () => {
    const began = Date.now(); const seen: string[] = [];
    await world.adminCall('POST', '/v1/voice/engine/install', {});
    for (;;) { await sleep(500); const v = await view(); const now = v.state + '/' + (v.stopWords?.state ?? 'nothing lacking'); if (seen.at(-1)?.split(' ')[0] !== now.replaceAll(' ', '_')) seen.push(now.replaceAll(' ', '_') + ' +' + Math.round((Date.now() - began) / 1000) + 's'); if ((v.state !== 'installing' && v.state !== 'not_installed' && v.stopWords?.state !== 'downloading' && (v.stopWords !== undefined || (await files()).length >= 5)) || Date.now() - began > 900_000) break; }
    out('INSTALL ' + seen.join(' > '));
    const first = await sums(); must('after Install the model is here, each file of its pin', pinned(first), first.join(', '));
    await page.goto(world.siteOrigin + '/d/' + encodeURIComponent(world.daemonId) + '/settings/voice/voice-mode');
    await page.locator('[data-voice-engine-ready]').waitFor({ timeout: 60_000 }); await sleep(1500);
    must('the page says nothing while it is here', (await note()) === 'none', await note());
    for (const f of await files()) await Bun.file(f).unlink();
    await page.reload(); await page.locator('[data-voice-engine-ready]').waitFor({ timeout: 60_000 }); await sleep(1500);
    must('files gone: the page says so and offers it', (await note()) === 'missing', (await note()) + ' ' + (await row().innerText()).replaceAll('\n', ' / ').slice(0, 420)); await shot('missing');
    const press = Date.now(); await page.locator('[data-voice-stop-words-fetch]').click();
    const after: string[] = []; while (Date.now() - press < 180_000) { const n = await note(); if (after.at(-1)?.split(' ')[0] !== n) after.push(n + ' +' + (Date.now() - press) + 'ms'); if (n === 'none') break; await sleep(50); }
    must('one press brings it, and the line goes by itself', (await note()) === 'none', after.join(' > '));
    const again = await sums(); must('each file is of its pin again', pinned(again), again.join(', '));
    // A call: the spotter must really load from these files (its own log line), not only lie there.
    await page.goto(chatUrl(world)); await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 }); await sleep(2500);
    const talk = page.locator('[data-voice-mode-start]').first(); await talk.click();
    await page.waitForFunction(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').includes('Listening'), null, { timeout: 120_000 });
    const keywords = async (): Promise<string[]> => (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).split('\n').filter(l => /voice\.keywords\.(loaded|load_error|refused|stopped|given_up)/u.test(l));
    for (let n = 0; n < 60 && (await keywords()).length === 0; n += 1) await sleep(500);
    const told = await keywords(); must('in a call the spotter loads', told.some(l => l.includes('voice.keywords.loaded')) && told.length === 1, told.map(l => l.slice(0, 260)).join(' ## '));
    await talk.click(); await sleep(2500);
    await page.goto(world.siteOrigin + '/d/' + encodeURIComponent(world.daemonId) + '/settings/voice/voice-mode'); await page.locator('[data-voice-engine-ready]').waitFor({ timeout: 60_000 }); await sleep(1500);
    // The question before removing, on the real machine.
    await page.locator('[data-voice-remove="speech"]').click(); const asked = await page.locator('[data-voice-remove-ask="speech"]').innerText(); await shot('asked');
    await sleep(1500); must('the first press removes nothing', (await view()).state === 'ready', asked.replaceAll('\n', ' / '));
    await page.locator('[data-voice-remove-no="speech"]').click(); await sleep(1000); must('Keep it keeps it', (await view()).state === 'ready' && (await page.locator('[data-voice-remove-ask="speech"]').count()) === 0, (await view()).state ?? '?');
    await page.locator('[data-voice-remove="speech"]').click(); await page.locator('[data-voice-remove-yes="speech"]').click(); await sleep(4000);
    must('Remove speech removes it', (await view()).state === 'not_installed', ((await view()).state ?? '?') + ', page ' + ((await row().getAttribute('data-voice-engine')) ?? '?'));
    out('LOG ' + (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).split('\n').filter(l => /voice\.keywords\./u.test(l)).map(l => { const j = JSON.parse(l) as { message: string; fields?: unknown }; return j.message + ' ' + JSON.stringify(j.fields ?? {}).slice(0, 160); }).join(' ## '));
    out('END bad=' + bad);
  });
});
