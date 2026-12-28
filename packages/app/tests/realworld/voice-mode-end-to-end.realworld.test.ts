/**
 * VOICE MODE END TO END, in a real browser against a real sandbox daemon with the real speech engine.
 *
 * The real signed app and a sandbox daemon (own temp home, loopback, ephemeral ports, relay off). The speech models are COPIED
 * (read-only source) from a machine that already has them installed: `FY_VOICE_E2E_MODELS=<dir with kokoro-82m-int8 and
 * parakeet-tdt-0.6b-v3>`, so the test never downloads. The daemon is the COMPILED `fyd` (`FY_VOICE_E2E_FYD=<path>`), because voice runs
 * its speech host only as `<daemon> --plugin-child voice-host`. Chrome's fake microphone plays a recorded clip ("please fix the login
 * redirect and run the tests again") into the shipped microphone path. The proof, in order:
 *   1. the Talk button is pressed (a tap) and the controls (waveform, two mutes, Stop) appear in the composer: no overlay;
 *   2. the machine's Parakeet hears the clip (the status moves on from loading);
 *   3. the ferret receives the line (the talking ferret's transcript holds it);
 *   4. a `<voice>` reply written to the ferret's transcript is spoken by the machine's Kokoro voice: the Stop button says so.
 *   5. the speed button in the controls: three presses save 2× in the machine's `voice.yaml`, and the next reply is spoken faster.
 * Set `FY_VOICE_E2E_SHOTS_DIR` to keep the pictures. Skipped unless the models dir is given.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

const MODELS = process.env.FY_VOICE_E2E_MODELS ?? '';
const shots = process.env.FY_VOICE_E2E_SHOTS_DIR ?? '';
/** The compiled `fyd` (`COMPILE_TARGETS=linux-x64-baseline scripts/release/compile.sh`): the speech host runs only inside one. */
const DAEMON = process.env.FY_VOICE_E2E_FYD ?? '';
const CLIP = join(import.meta.dir, '../../../plugins/voice/tests/realworld/dev/speed-bench/clip-5s.wav');

setDefaultTimeout(900_000);
/** Silence before the clip: the machine's speech takes a while to load on a busy box, and the fake microphone starts at the press. */
const LEAD_S = Number(process.env.FY_VOICE_E2E_LEAD_S ?? '90');

const pcmOf = (wav: Uint8Array): Int16Array => {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const at = Buffer.from(wav).indexOf('data') + 8;
  return Int16Array.from({ length: (wav.byteLength - at) >> 1 }, (_, index) => view.getInt16(at + index * 2, true));
};

/** A 16 kHz mono 16-bit WAV: `lead` seconds of silence, the clip, then `tail` seconds of silence. */
const wavOf = (clip: Int16Array, lead: number, tail: number): Uint8Array => {
  const samples = 16_000 * lead + clip.length + 16_000 * tail;
  const out = new Uint8Array(44 + samples * 2);
  const view = new DataView(out.buffer);
  const text = (at: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(at + index, value.charCodeAt(index));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples * 2, true);
  for (let index = 0; index < clip.length; index += 1)
    view.setInt16(44 + (16_000 * lead + index) * 2, clip[index] ?? 0, true);
  return out;
};

let world: World;
let browser: Browser;
let context: BrowserContext;
let page: Page;

describe.skipIf(MODELS === '' || DAEMON === '')('voice mode end to end', () => {
  beforeAll(async () => {
    if (shots !== '') await mkdir(shots, { recursive: true });
    const wav = join(tmpdir(), `fy-voice-e2e-${process.pid}.wav`);
    await writeFile(wav, wavOf(pcmOf(new Uint8Array(await readFile(CLIP))), LEAD_S, 30));
    world = await startWorld({ seed: 13, talk: true, board: false, voiceModels: MODELS, daemonBinary: DAEMON });
    const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium') ?? undefined;
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: [
        '--proxy-server=socks5://127.0.0.1:9',
        '--proxy-bypass-list=127.0.0.1;localhost',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        `--use-file-for-fake-audio-capture=${wav}%noloop`,
      ],
    });
    context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 1,
      isMobile: true,
      hasTouch: true,
      serviceWorkers: 'allow',
      permissions: ['microphone'],
    });
    page = await context.newPage();
    const target = await world.pairTarget();
    await page.goto(target.url);
    await page.evaluate(fragment => {
      window.location.hash = fragment;
    }, target.fragment);
    await pageSettled(page);
    await page.getByRole('button', { name: 'Connect' }).click();
    const offer = page.locator('[data-first-passkey-offer]');
    await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
    if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
    await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
      timeout: 240_000,
      polling: 500,
    });
  });

  afterAll(async () => {
    await browser?.close();
    await world?.stop();
  });

  const shot = async (name: string): Promise<void> => {
    if (shots !== '') await page.screenshot({ path: `${shots}/${name}.png` });
  };

  test('tap Talk: the controls appear, the machine hears the line, the ferret gets it, and a reply is spoken', async () => {
    await page.goto(chatUrl(world));
    await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
    const button = page.locator('[data-voice-mode-start]');
    await button.waitFor({ state: 'visible', timeout: 30_000 });
    await button.tap();
    // 1. the controls are in the composer, and nothing covers it.
    await page.locator('[data-voice-mode-controls]').waitFor({ state: 'visible', timeout: 120_000 });
    expect(await page.locator('[data-voice-mode="on"]').count()).toBe(0);
    await shot('1-controls-open');
    // 2. the machine's speech engine hears the clip: the status moves on, and the line reaches the ferret (step 3).
    const statuses: string[] = [];
    const watch = setInterval(() => {
      void page
        .locator('[data-voice-mode-start]')
        .getAttribute('title', { timeout: 1000 })
        .then(text => {
          if (text === null) return;
          if (statuses.at(-1) !== text.trim()) statuses.push(text.trim());
        })
        .catch(() => undefined);
    }, 500);
    try {
      await page.waitForFunction(
        () => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').includes('Listening'),
        null,
        { timeout: 200_000, polling: 250 },
      );
    } catch (failure) {
      clearInterval(watch);
      console.log(`statuses: ${JSON.stringify(statuses)}`);
      console.log(`engine: ${(await world.adminCall('GET', '/v1/voice/engine')).text.slice(0, 600)}`);
      console.log(
        `daemon log tail: ${(await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).split('\n').slice(-25).join('\n')}`,
      );
      await shot('2-FAILED');
      throw failure;
    }
    clearInterval(watch);
    console.log(`statuses: ${JSON.stringify(statuses)}`);
    await shot('2-listening');
    // 3. the line reached the ferret.
    const transcript = world.talk?.transcript;
    expect(transcript).toBeDefined();
    const deadline = Date.now() + 120_000;
    let held = '';
    while (Date.now() < deadline) {
      held = await readFile(transcript?.file() as string, 'utf8');
      if (held.toLowerCase().includes('login')) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    expect(held.toLowerCase()).toContain('login');
    await shot('3-sent-to-ferret');
    // 4. the ferret answers in a <voice> line; the machine speaks it.
    transcript?.append(['<voice>I fixed the login redirect and the tests pass.</voice>']);
    const seen: string[] = [];
    const speakDeadline = Date.now() + 120_000;
    while (Date.now() < speakDeadline) {
      const status = (await page.locator('[data-voice-mode-start]').getAttribute('title'))?.trim() ?? '';
      if (seen.at(-1) !== status) seen.push(status);
      if (/speak|read|answer|repl/iu.test(status)) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    console.log(`status over time: ${JSON.stringify(seen)}`);
    await shot('4-reply-spoken');
    expect(seen.some(status => /speak|read|answer|repl/iu.test(status))).toBe(true);
    // 5. faster, while the call is on.
    const speed = page.locator('[data-voice-mode-speed]');
    const box = await speed.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual(44);
    for (const said of ['1.2×', '1.5×', '2×']) {
      await speed.tap();
      await page.waitForFunction(
        text => document.querySelector('[data-voice-mode-speed]')?.textContent === text,
        said,
        { timeout: 10_000 },
      );
    }
    const file = join(world.daemon.home, 'config', 'voice.yaml');
    const saved = Date.now() + 30_000;
    let text = '';
    while (Date.now() < saved && !text.includes('speed: 2')) {
      text = await readFile(file, 'utf8').catch(() => '');
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    expect(text).toContain('speed: 2');
    // A computer that cannot make speech that fast says which speed it holds, and speaks at that.
    const limit = await page
      .locator('[data-voice-speed-note]')
      .innerText({ timeout: 6_000 })
      .catch(() => '');
    console.log(`limit: ${limit}`);
    await shot('5-two-times');
    const spoken = async (): Promise<string[]> =>
      (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8'))
        .split('\n')
        .filter(line => line.includes('voice.reply.spoke'));
    const before = (await spoken()).length;
    transcript?.append([
      '<voice>This sentence is spoken faster than the first one was, and every word is still there.</voice>',
    ]);
    const heard = Date.now() + 120_000;
    while (Date.now() < heard && (await spoken()).length === before)
      await new Promise(resolve => setTimeout(resolve, 250));
    const lines = (await spoken()).slice(before);
    console.log(`spoken after the press: ${lines.join('\n')}`);
    expect(lines.length).toBeGreaterThan(0);
    const at = Math.max(...lines.map(line => Number(/"speed":([\d.]+)/u.exec(line)?.[1] ?? 0)));
    if (limit === '') expect(at).toBe(2);
    else expect(at).toBeLessThan(2);
    await shot('5-reply-at-two-times');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 800 });
    await speed.waitFor({ state: 'visible' });
    await shot('5-wide');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
