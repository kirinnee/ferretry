/**
 * VOICE MODE HANDS-FREE in a real browser (the panel scene, `fixtures/voice-mode-panel-scene.tsx`), at 390 and 1440 px in light
 * and dark. A fake `navigator.wakeLock` proves the screen lock is held while voice mode is on and released on End. "Data used"
 * is drawn from the stream's own counters and never shows less than the units the page really sent. After ten quiet seconds
 * (a fake clock) on a touch screen the pocket view is black with the state in one big word and one End that is at least 44 px
 * and 30 % of the screen's height; a tap elsewhere wakes it, End ends voice mode. A desktop never gets one. Hiding the page keeps voice mode on and says
 * nothing (the "Keep Ferretry open" banner is gone: a microphone that goes quiet says "Mic paused", V-11). Set `FY_VOICE_HANDSFREE_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_VOICE_HANDSFREE_SHOTS_DIR ?? '';

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-voice-handsfree-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/voice-mode-panel-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the hands-free scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1440', width: 1_440, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

/** A wake lock the page can be asked about: how many were requested, how many are held now. */
const FAKE_WAKE_LOCK = `
  window.__wake = { requests: 0, held: 0 };
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
    request: async () => {
      window.__wake.requests += 1; window.__wake.held += 1;
      let held = true;
      return { release: async () => { if (held) { held = false; window.__wake.held -= 1; } }, addEventListener: () => {} };
    },
  } });
`;

describe('Voice mode, hands-free', () => {
  for (const viewport of VIEWPORTS) {
    for (const theme of ['studio-light', 'studio-dark'] as const) {
      const open = async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        await tab.addInitScript(FAKE_WAKE_LOCK);
        await tab.clock.install();
        await tab.goto(`${origin}/?theme=${theme}&talk=hearing`);
        await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
        await tab.locator('[data-voice-mode-start]').click();
        await tab.locator('[data-voice-mode="on"]').waitFor({ state: 'visible' });
        return { context, tab };
      };
      type Tab = Awaited<ReturnType<typeof open>>['tab'];
      const wakeOf = async (tab: Tab) =>
        await tab.evaluate(() => (window as unknown as { __wake: { requests: number; held: number } }).__wake);
      const shot = async (tab: Tab, name: string) => {
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-${name}.png`) });
      };

      it(`holds the screen awake while on and lets go on End; says the data used (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open();
        try {
          await tab.waitForFunction(() => (window as unknown as { __wake: { held: number } }).__wake.held === 1);
          expect(await wakeOf(tab)).toEqual({ requests: 1, held: 1 });
          await tab.locator('[data-voice-mode-words]').filter({ hasText: 'please check the build' }).waitFor();
          await tab.clock.fastForward(2_000);
          const used = tab.locator('[data-voice-mode-data-used]');
          await used.waitFor({ state: 'visible' });
          // The page sent `units` microphone units of 1,344 bytes each: the counter cannot show less than that (it is read once
          // a second, so it may lag by a second of units, which is at most 25).
          const units = (await tab.evaluate(
            () => (window as unknown as { __fake: { units: number } }).__fake.units,
          )) as number;
          const text = (await used.innerText()).replace('Data used: ', '');
          const kb = text.endsWith(' MB') ? Number.parseFloat(text) * 1_000 : Number.parseFloat(text);
          expect(text).toMatch(/^\d+(\.\d)? (KB|MB)$/u);
          expect(kb).toBeGreaterThan(Math.max(0, ((units - 25) * 1_344) / 1_000 - 1));
          expect(kb).toBeLessThan(((units + 25) * 1_344 + 4_000_000) / 1_000);
          await shot(tab, 'on');
          await tab.locator('[data-voice-mode-end]').click();
          await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
          await tab.waitForFunction(() => (window as unknown as { __wake: { held: number } }).__wake.held === 0);
          expect(await wakeOf(tab)).toEqual({ requests: 1, held: 0 });
        } finally {
          await context.close();
        }
      });

      it(`pocket view after ten quiet seconds: ${viewport.phone ? 'black, one big End, a tap wakes it' : 'never on a desktop'} (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open();
        try {
          await tab.clock.fastForward(9_000);
          expect(await tab.locator('[data-voice-mode-pocket]').count()).toBe(0);
          await tab.clock.fastForward(2_000);
          if (!viewport.phone) {
            expect(await tab.locator('[data-voice-mode-pocket]').count()).toBe(0);
            await shot(tab, 'no-pocket');
            return;
          }
          const pocket = tab.locator('[data-voice-mode-pocket]');
          await pocket.waitFor({ state: 'visible' });
          const look = await tab.evaluate(() => {
            const view = document.querySelector('[data-voice-mode-pocket]') as HTMLElement;
            const end = document.querySelector('[data-pocket-end]') as HTMLElement;
            const box = end.getBoundingClientRect();
            const word = document.querySelector('[data-pocket-state]') as HTMLElement;
            return {
              background: getComputedStyle(view).backgroundColor,
              height: box.height,
              share: box.height / window.innerHeight,
              inside: box.left >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight,
              ends: document.querySelectorAll('[data-pocket-end]').length,
              word: word.textContent,
              wordSize: Number.parseFloat(getComputedStyle(word).fontSize),
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            };
          });
          expect(look.background).toBe('rgb(0, 0, 0)');
          expect(look.height).toBeGreaterThanOrEqual(44);
          expect(look.share).toBeGreaterThanOrEqual(0.3);
          expect(look.inside).toBe(true);
          expect(look.ends).toBe(1);
          expect(['Hearing', 'Listening', 'Working', 'Starting']).toContain(look.word as string);
          expect(look.wordSize).toBeGreaterThanOrEqual(40);
          expect(look.overflow).toBeLessThanOrEqual(0);
          await shot(tab, 'pocket');
          // A tap anywhere but End wakes the panel, and the tap's click does NOT land on what lies beneath the view: a button
          // with a click counter sits under the tap point and stays at 0, and the one click the document hears is the pocket's.
          await tab.evaluate(() => {
            const w = window as unknown as { __under: number; __clicks: string[] };
            w.__under = 0;
            w.__clicks = [];
            const under = document.createElement('button');
            under.setAttribute('data-under-pocket', '');
            under.style.cssText = 'position:fixed;left:100px;top:150px;width:200px;height:100px;z-index:1';
            under.addEventListener('click', () => {
              w.__under += 1;
            });
            document.body.append(under);
            document.addEventListener(
              'click',
              event => {
                w.__clicks.push((event.target as Element).closest('[data-voice-mode-pocket]') ? 'pocket' : 'other');
              },
              true,
            );
          });
          await tab.touchscreen.tap(viewport.width / 2, 200);
          await pocket.waitFor({ state: 'detached' });
          expect(await tab.evaluate(() => (window as unknown as { __under: number }).__under)).toBe(0);
          expect(await tab.evaluate(() => (window as unknown as { __clicks: string[] }).__clicks)).toEqual(['pocket']);
          await tab.evaluate(() => document.querySelector('[data-under-pocket]')?.remove());
          // Voice mode stays on and the screen lock stays held.
          expect(await tab.locator('[data-voice-mode="on"]').isVisible()).toBe(true);
          expect((await wakeOf(tab)).held).toBe(1);
          // Quiet again, then End from the pocket ends voice mode and gives the composer back.
          await tab.clock.fastForward(11_000);
          await pocket.waitFor({ state: 'visible' });
          await tab.locator('[data-pocket-end]').tap();
          await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
          expect(await tab.locator('[data-voice-mode-pocket]').count()).toBe(0);
          expect((await wakeOf(tab)).held).toBe(0);
        } finally {
          await context.close();
        }
      });

      it(`keeps voice mode on, with no banner, when the page is hidden (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open();
        try {
          expect(await tab.locator('[data-voice-mode-keep-open]').count()).toBe(0);
          await tab.evaluate(() => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
            document.dispatchEvent(new Event('visibilitychange'));
          });
          expect(await tab.locator('[data-voice-mode-keep-open]').count()).toBe(0);
          expect(await tab.locator('[data-voice-mode="on"]').isVisible()).toBe(true);
          expect(
            await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          ).toBeLessThanOrEqual(0);
          await shot(tab, 'page-hidden');
        } finally {
          await context.close();
        }
      });
    }
  }
});
