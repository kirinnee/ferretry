/**
 * Settings › Voice mode › "Pause before sending" in a real browser (`fixtures/voice-mode-scene.tsx`), at 390 and 1280 px, light
 * and dark: the three choices are drawn with their seconds, Quick (0.5 s) is chosen, every choice is a 44 px target on a phone, and nothing
 * sticks out of the row. Set `FY_VOICE_PAUSE_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
const asStudio = (schemes: readonly ('light' | 'dark')[]) => schemes.map(scheme => `studio-${scheme}` as const);

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_VOICE_PAUSE_SHOTS_DIR ?? '';

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-voice-pause-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/voice-mode-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the voice mode scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

describe('Pause before sending', () => {
  for (const viewport of sampledEntries(VIEWPORTS))
    for (const theme of asStudio(schemesAt(VIEWPORTS, viewport)))
      it(`is drawn with its three choices, 44 px each on a phone, inside its row (${viewport.name}, ${theme})`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        try {
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const tab = await context.newPage();
          await tab.goto(`${origin}/?theme=${theme}&state=ready`);
          const row = tab.locator('[data-setting-id="voice-mode-pause"]');
          await row.waitFor({ state: 'visible' });
          const labels = (await row.locator('[role="radiogroup"] label').allInnerTexts()).map(text =>
            text.replaceAll(' ', ' '),
          );
          expect(labels).toEqual(['Quick (0.5 s)', 'Normal (1 s)', 'Thinker (1.5 s)']);
          expect(await row.locator('input[value="quick"]').isChecked()).toBe(true);
          const boxes = await row.locator('[role="radiogroup"] label').evaluateAll(nodes =>
            nodes.map(node => {
              const { height, right } = node.getBoundingClientRect();
              return { height, right };
            }),
          );
          const rowRight = (await row.boundingBox())?.x ?? 0;
          const rowWidth = (await row.boundingBox())?.width ?? 0;
          for (const box of boxes) {
            if (viewport.phone) expect(box.height).toBeGreaterThanOrEqual(43.5);
            expect(box.right).toBeLessThanOrEqual(rowRight + rowWidth + 1);
          }
          expect(
            await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          ).toBeLessThanOrEqual(0);
          if (shotsDir !== '') {
            await tab.setViewportSize({ width: viewport.width, height: 1_400 });
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-pause.png`), fullPage: true });
          }
        } finally {
          await context.close();
        }
      });
});
