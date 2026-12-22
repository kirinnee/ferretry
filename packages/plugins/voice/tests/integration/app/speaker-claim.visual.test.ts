/**
 * "THAT WAS ME" on the greyed bubble, in a real browser (`fixtures/speaker-claim-scene.tsx`), at 390 and 1280 px, light and dark:
 * the button is on screen, at least 44 px tall, not clipped; a tap asks for the claim once; the late-tap note shows with no button.
 * Set `FY_SPEAKER_CLAIM_SHOTS_DIR` to keep the pictures.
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
const shotsDir = process.env.FY_SPEAKER_CLAIM_SHOTS_DIR ?? '';

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-speaker-claim-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/speaker-claim-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the speaker claim scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

describe('"That was me" on a greyed dropped turn', () => {
  for (const viewport of sampledEntries(VIEWPORTS))
    for (const theme of asStudio(schemesAt(VIEWPORTS, viewport)))
      it(`shows the button, then the late-tap note (${viewport.name}, ${theme})`, async () => {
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
          await tab.goto(`${origin}/?theme=${theme}`);
          await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
          const buttons = tab.locator('[data-live-draft-claim]');
          expect(await buttons.count()).toBe(2);
          for (const button of await buttons.all()) {
            expect((await button.textContent()) ?? '').toBe('That was me');
            const box = await button.boundingBox();
            // The chip is one small line; the button's target is the 44 px ring around its words.
            expect(
              await button.evaluate(node => Number.parseFloat(getComputedStyle(node, '::after').height)),
            ).toBeGreaterThanOrEqual(43.5);
            expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
            expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
          }
          expect(
            await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          ).toBeLessThanOrEqual(0);
          await settled(tab);
          const report = await textContrast(tab, {
            within: '[data-fake-chat]',
            probes: { words: '.fy-voice-chip__words', why: '.fy-voice-chip__why', button: '[data-live-draft-claim]' },
          });
          expect(report.failures).toEqual([]);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-button.png`) });

          // The focus ring: tab to the first button.
          await tab.keyboard.press('Tab');
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-focus.png`) });

          await buttons.first().click();
          expect(await tab.evaluate(() => (window as unknown as { __claims: number[] }).__claims)).toEqual([0]);
          // The machine no longer holds turn 0: the note, no button; turn 1 keeps its button.
          await tab.evaluate(() => (window as unknown as { __expire: (turn: number) => void }).__expire(0));
          const note = tab.locator('[data-live-draft-unclaimed="expired"]');
          await note.waitFor({ state: 'visible' });
          expect(await note.textContent()).toBe('Too late to send that one. Please say it again.');
          expect(await tab.locator('[data-live-draft-claim="0"]').count()).toBe(0);
          await tab.evaluate(() => (window as unknown as { __fail: (turn: number) => void }).__fail(1));
          await tab.locator('[data-live-draft-unclaimed="failed"]').waitFor({ state: 'visible' });
          await settled(tab);
          // The late-tap note is a warning, drawn with the status token: it reads in both themes.
          const late = await textContrast(tab, {
            within: '[data-fake-chat]',
            probes: { late: '[data-live-draft-unclaimed="expired"]' },
          });
          expect(late.failures).toEqual([]);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-expired.png`) });
        } finally {
          await context.close();
        }
      });
});
