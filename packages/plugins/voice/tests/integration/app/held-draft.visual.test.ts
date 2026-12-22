/**
 * V3 in a real browser (`fixtures/held-draft-scene.tsx`, fake data, no daemon): held words are ONE "Not sent yet" bubble (and the
 * run of expired fragments ONE greyed bubble), at 390, 980 (a fold) and 1280 px, light and dark: one bubble, inside the viewport, no
 * horizontal scroll, readable text. Set `FY_HELD_DRAFT_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, settled, sharedChromium, textContrast } from '@ferretry/app/testing/browser';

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
const asStudio = (schemes: readonly ('light' | 'dark')[]) => schemes.map(scheme => `studio-${scheme}` as const);

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_HELD_DRAFT_SHOTS_DIR ?? '';

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-held-draft-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/held-draft-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the held draft scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  { name: '390', width: 390, height: 844, phone: true },
  { name: '980', width: 980, height: 900, phone: false },
  { name: '1280', width: 1_280, height: 800, phone: false },
] as const;

describe('held words are one bubble', () => {
  for (const viewport of sampledEntries(VIEWPORTS))
    for (const theme of asStudio(schemesAt(VIEWPORTS, viewport)))
      for (const scene of ['grown', 'expired'] as const)
        it(`${scene}: one bubble that fits (${viewport.name}, ${theme})`, async () => {
          const context = await browser.newContext({
            viewport: { width: viewport.width, height: viewport.height },
            hasTouch: viewport.phone,
            isMobile: viewport.phone,
            deviceScaleFactor: viewport.phone ? 2 : 1,
          });
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const tab = await context.newPage();
          try {
            await tab.goto(`${origin}/?theme=${theme}&scene=${scene}`);
            await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
            const bubbles = tab.locator('[data-live-draft]');
            expect(await bubbles.count()).toBe(1);
            const held = tab.locator('[data-live-draft-held]');
            expect(await held.count()).toBe(scene === 'grown' ? 1 : 0);
            expect(await tab.locator('[data-live-draft-not-sent]').count()).toBe(scene === 'expired' ? 1 : 0);
            const box = await bubbles.first().boundingBox();
            expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
            expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
            expect(
              await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
            ).toBeLessThanOrEqual(0);
            await settled(tab);
            const report = await textContrast(tab, {
              within: '[data-fake-chat]',
              probes:
                scene === 'grown'
                  ? { words: '.fy-voice-draft__held-words', badge: '.fy-voice-draft__held-badge .kt-badge__text' }
                  : { words: '.fy-voice-chip__words', why: '.fy-voice-chip__why' },
            });
            expect(report.failures).toEqual([]);
            if (shotsDir !== '')
              await tab.screenshot({ path: join(shotsDir, `${scene}-${viewport.name}-${theme}.png`) });
          } finally {
            await context.close();
          }
        });
});
