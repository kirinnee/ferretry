/**
 * THE VOICE MARKERS, QUIET, in a real browser (`fixtures/voice-markers-scene.tsx`): the voice-mode entry message is one quiet chip
 * ("Voice mode on"; the chat's own quiet row is Conversation's test), and a spoken turn is chips ("Spoken", "You cut in after: '…'") above the person's words. Nothing on screen
 * prints a raw `(voice)` or `[cut after: …]`, nothing crosses the viewport, at 390 and 1280, light and dark. `?before=1` is the
 * raw text the chat used to show (kept as the "before" pictures).
 * Set `FY_VOICE_MARKERS_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_VOICE_MARKERS_SHOTS_DIR ?? '';
const SCENE_CSS = `
  html, body, #root { height: 100%; margin: 0; }
  .scene-chat { box-sizing: border-box; display: flex; flex-direction: column; inset: 0; position: fixed; overflow: auto; }
  .scene-chat .fy-transcript-shell { margin: 0 auto; max-width: 760px; padding: 0 16px; width: 100%; box-sizing: border-box; }
`;

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-voice-markers-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/voice-markers-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the voice markers scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${SCENE_CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

describe('the voice markers in the chat', () => {
  for (const viewport of VIEWPORTS)
    for (const mode of ['light', 'dark'] as const) {
      const open = async (before: boolean) => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: mode,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        await tab.goto(`${origin}/?mode=${mode}${before ? '&before=1' : ''}`);
        await tab.locator('[data-scene-spoken] article').first().waitFor({ state: 'visible' });
        return { context, tab };
      };

      it(`before: the raw markers are what was drawn (${viewport.name}, ${mode})`, async () => {
        const { context, tab } = await open(true);
        try {
          const text = await tab.locator('.scene-chat').innerText();
          expect(text).toContain('(voice) check the logs');
          expect(text).toContain('[cut after:');
          expect(text).toContain('(voice mode off)');
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `before-${viewport.name}-${mode}.png`) });
        } finally {
          await context.close();
        }
      });

      it(`after: quiet chips and one quiet row, no raw marker, nothing past the screen (${viewport.name}, ${mode})`, async () => {
        const { context, tab } = await open(false);
        try {
          const text = await tab.locator('.scene-chat').innerText();
          expect(text).not.toContain('(voice');
          expect(text).not.toContain('[cut after');
          expect(text).toContain('Voice mode on');
          expect(text).toContain('Voice mode off');
          const chips = await tab.locator('[data-voice-marker]').allInnerTexts();
          expect(chips).toEqual([
            'Voice mode on',
            'Spoken',
            "You cut in after: 'use the old name, and then'",
            'Spoken',
            'Voice mode off',
          ]);
          expect(await tab.locator('[data-scene-spoken] p').allInnerTexts()).toEqual([
            'check the logs for the failing build',
            'stop, use the other folder instead',
          ]);
          // The chips wrap inside their bubble: nothing is wider than the screen.
          for (const chip of await tab.locator('[data-voice-marker]').all()) {
            const box = await chip.boundingBox();
            expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
            expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width + 0.5);
          }
          expect(
            await tab.evaluate(() => (document.querySelector('.scene-chat')?.scrollWidth ?? 0) - window.innerWidth),
          ).toBeLessThanOrEqual(0);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `after-${viewport.name}-${mode}.png`) });
        } finally {
          await context.close();
        }
      });
    }
});
