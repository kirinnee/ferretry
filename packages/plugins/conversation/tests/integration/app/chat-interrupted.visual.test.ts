/**
 * A TURN A DAEMON RESTART CUT OFF, in a real browser: the real `Transcript` says the runner's sentence in the live line's place when
 * no turn is working (`fixtures/chat-interrupted-scene.tsx`). The sentence is fully visible (it wraps, never cut) and nothing
 * crosses the viewport, at 390 and 1440, light and dark, at the default rounding (Studio) and the highest (Neumorphism).
 * Set `FY_CHAT_INTERRUPTED_SHOTS_DIR` to keep the screenshots.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

/**
 * THE SAMPLE. The default run draws ONE phone-light and ONE desktop-dark cell (every STATE below runs in both); the nightly
 * grid (FY_VISUAL_GRID=full) draws every width in both schemes.
 */
type Sized = number | { readonly width: number } | { readonly viewport: { readonly width: number } };
const widthOf = (entry: Sized): number =>
  typeof entry === 'number' ? entry : 'width' in entry ? entry.width : entry.viewport.width;
const sampleGrid = (entries: readonly Sized[]) =>
  cells(entries.flatMap(entry => (['light', 'dark'] as const).map(scheme => ({ width: widthOf(entry), scheme }))));
const sampledEntries = <Entry extends Sized>(entries: readonly Entry[]): readonly Entry[] => {
  const picked = sampleGrid(entries);
  return entries.filter(entry => picked.some(cell => cell.width === widthOf(entry)));
};
const schemesAt = (entries: readonly Sized[], entry: Sized): readonly ('light' | 'dark')[] =>
  sampleGrid(entries)
    .filter(cell => cell.width === widthOf(entry))
    .map(cell => cell.scheme);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_CHAT_INTERRUPTED_SHOTS_DIR ?? '';
const SENTENCE = 'the daemon restarted while this turn was running; it was not finished';

const SCENE_CSS = `
  html, body, #root { height: 100%; margin: 0; }
  .scene-chat { box-sizing: border-box; display: flex; flex-direction: column; inset: 0; position: fixed; }
  .scene-chat .fy-transcript-shell { flex: 1 1 auto; margin: 0 auto; max-width: 760px; padding: 0 16px; width: 100%; box-sizing: border-box; }
`;
// Studio is the default rounding; Neumorphism has the highest radii of the shipped styles.
const ROUNDING = { default: 'studio', highest: 'neumorphism' } as const;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-chat-interrupted-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/chat-interrupted-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the chat-interrupted scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${SCENE_CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

describe('the cut-off turn line', () => {
  for (const width of sampledEntries([390, 1_440] as const))
    for (const mode of schemesAt([390, 1_440] as const, width))
      for (const [rounding, family] of Object.entries(ROUNDING))
        it(`says the sentence whole and inside the screen, ${width}px, ${mode}, ${rounding} rounding`, async () => {
          const phone = width === 390;
          const context = await browser.newContext({
            viewport: { width, height: phone ? 844 : 900 },
            colorScheme: mode,
            deviceScaleFactor: phone ? 2 : 1,
            ...(phone ? { isMobile: true, hasTouch: true } : {}),
          });
          try {
            const origin = server?.url.origin ?? '';
            await context.route('**/*', async route =>
              new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
            );
            const tab = await context.newPage();
            await tab.goto(`${origin}/?style=${family}&mode=${mode}`);
            await tab.waitForSelector('[data-activity-interrupted]');
            const line = tab.locator('[data-activity-interrupted]');
            expect(await line.innerText()).toBe(SENTENCE);
            const box = await line.boundingBox();
            expect(box).not.toBeNull();
            // Whole and on screen: it wraps rather than being cut, and nothing runs past either edge.
            expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
            expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
            const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
            expect(overflow).toBeLessThanOrEqual(0);
            const clipped = await line.evaluate(node => {
              const inner = node.querySelector('b') as HTMLElement;
              return inner.scrollWidth > inner.clientWidth + 1 && getComputedStyle(inner).textOverflow === 'ellipsis';
            });
            expect(clipped).toBe(false);
            if (shotsDir !== '')
              await tab.screenshot({
                path: join(shotsDir, `chat-interrupted-${width}-${mode}-${rounding}.png`),
              });
          } finally {
            await context.close();
          }
        }, 60_000);
});
