/**
 * THE VOICE CALL IN A REAL BROWSER (`fixtures/voice-call-scene.tsx`), at 390 and 1280 px: the lock's icon, the not-sent chip
 * and the question take NO height in the page (owner 2026-12-21), and on another page the call bar is a row of its own that
 * covers nothing. Set `FY_VOICE_CALL_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const shotsDir = process.env.FY_VOICE_CALL_SHOTS_DIR ?? '';
let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-voice-call-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/voice-call-scene.tsx'],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the voice call scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  { name: '390', width: 390, height: 760, phone: true },
  { name: '1280', width: 1_280, height: 720, phone: false },
] as const;

type Hear = (patch: Record<string, unknown>) => void;

describe('the voice call on the page', () => {
  for (const viewport of VIEWPORTS) {
    const open = async (query: string) => {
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
      await tab.goto(`${origin}/${query}`);
      return { context, tab };
    };
    type Tab = Awaited<ReturnType<typeof open>>['tab'];
    const box = async (tab: Tab, selector: string) => {
      const found = await tab.locator(selector).boundingBox();
      if (found === null) throw new Error(`${selector} is not drawn`);
      return found;
    };
    const shot = async (tab: Tab, name: string) => {
      if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${name}.png`) });
    };
    const sideways = (tab: Tab) => tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

    it(`${viewport.name}: the lock icon, the not-sent chip and the question add no height`, async () => {
      const { context, tab } = await open('');
      const hear = async (patch: Record<string, unknown>) => {
        await tab.evaluate(given => (window as unknown as { __hear: Hear }).__hear(given), {
          state: 'listening',
          turn: 0,
          ...patch,
        });
      };
      try {
        await tab.locator('[data-voice-mode-controls]').waitFor();
        await hear({});
        const before = await box(tab, '.fy-chat-input');

        await hear({ speaker: { lock: 'locked' } });
        await tab.locator('[data-speaker-mark="locked"]').waitFor();
        expect(await box(tab, '.fy-chat-input')).toEqual(before);
        await shot(tab, 'lock-icon');
        // The keyboard reaches the icon and reads what a hover would.
        const tip = tab.locator('.fy-speaker-mark__tip');
        expect(await tip.isVisible()).toBe(false);
        for (let presses = 0; presses < 12 && !(await tip.isVisible()); presses += 1) await tab.keyboard.press('Tab');
        expect(await tip.isVisible()).toBe(true);
        expect(await sideways(tab)).toBe(0);
        expect(await box(tab, '.fy-chat-input')).toEqual(before);
        await shot(tab, 'lock-focus');

        const words = { turn: 0, rev: 0, offset: 0, total: 5, text: 'Okay.' };
        await hear({ speaker: { lock: 'locked' }, state: 'hearing', words: { ...words, final: false } });
        await hear({
          speaker: { lock: 'locked', verdict: 'unsure' },
          turn: 1,
          words: { ...words, rev: 1, final: true },
          last: { turn: 0, outcome: 'dropped', code: 'speaker_unsure' },
        });
        await tab.locator('.fy-voice-chip').waitFor();
        expect(await box(tab, '.fy-chat-input')).toEqual(before);
        const chip = await box(tab, '.fy-voice-chip');
        const composer = await box(tab, '[data-fake-composer]');
        // One line, sitting on the composer's top edge.
        expect(chip.height).toBeLessThan(40);
        expect(chip.y).toBeLessThan(composer.y);
        expect(chip.y + chip.height).toBeGreaterThan(composer.y);
        expect(await sideways(tab)).toBe(0);
        await shot(tab, 'rejection-chip');

        await hear({ speaker: { lock: 'locked', ask: 1 }, turn: 1 });
        await tab.locator('[data-speaker-ask]').waitFor();
        expect(await box(tab, '.fy-chat-input')).toEqual(before);
        await shot(tab, 'asking');
      } finally {
        await context.close();
      }
    });

    it(`${viewport.name}: on another page the call bar is its own row and covers nothing`, async () => {
      const { context, tab } = await open('?away=1');
      try {
        await tab.locator('[data-call-bar]').waitFor();
        const bar = await box(tab, '[data-call-bar]');
        expect(bar.y + bar.height).toBeLessThanOrEqual((await box(tab, 'main')).y);
        expect(bar.height).toBeLessThan(60);
        for (const key of ['[data-call-bar-back]', '[data-call-bar-mute]', '[data-call-bar-end]'])
          expect((await box(tab, key)).height).toBeGreaterThanOrEqual(viewport.phone ? 44 : 30);
        expect(await sideways(tab)).toBe(0);
        await shot(tab, 'call-bar');
      } finally {
        await context.close();
      }
    });
  }
});
