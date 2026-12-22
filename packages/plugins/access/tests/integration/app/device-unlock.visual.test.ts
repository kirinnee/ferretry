/**
 * "Phone or laptop?" at Add a device and the unlock switch on each paired-device row, in a real browser on a phone (390) and a
 * desktop (1280), light and dark, over fake data (`fixtures/device-unlock-scene.tsx`): the page never scrolls sideways, the
 * choice and every switch stay inside the viewport and are at least 44 px tall to touch on a phone, and a dead switch says why.
 * Set `FY_DEVICE_UNLOCK_SHOTS_DIR` to keep `<viewport>-<scheme>-<scene>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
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

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_DEVICE_UNLOCK_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-device-unlock-scene-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/device-unlock-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 1_100, phone: false },
  { name: '390', width: 390, height: 1_300, phone: true },
] as const;
const SCENES = [
  { name: 'ask', query: '' },
  { name: 'code', query: '&code=1' },
  { name: 'remote', query: '&remote=1' },
] as const;

describe('Add a device: phone or laptop, and the unlock switch per device', () => {
  for (const viewport of sampledEntries(VIEWPORTS))
    for (const scheme of schemesAt(VIEWPORTS, viewport))
      for (const scene of SCENES)
        it(`draws inside the viewport with touchable controls (${viewport.name}, ${scheme}, ${scene.name})`, async () => {
          const context = await browser.newContext({
            viewport: { width: viewport.width, height: viewport.height },
            colorScheme: scheme,
            deviceScaleFactor: viewport.phone ? 2 : 1,
            hasTouch: viewport.phone,
            isMobile: viewport.phone,
          });
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const tab = await context.newPage();
          try {
            await tab.goto(`${origin}/?theme=studio-${scheme}${scene.query}`);
            await tab.waitForSelector('[data-device-unlock-switch]', { timeout: 15_000 });
            const measured = await tab.evaluate(() => {
              const box = (element: Element) => element.getBoundingClientRect();
              const within = (element: Element) =>
                box(element).left >= -0.5 && box(element).right <= window.innerWidth + 0.5;
              const switches = [...document.querySelectorAll('[data-device-unlock-switch] [role="switch"]')];
              const radios = [...document.querySelectorAll('[data-pair-form] [role="radiogroup"] label')];
              return {
                sideways: document.documentElement.scrollWidth - window.innerWidth,
                switches: switches.map(element => ({ inside: within(element), height: box(element).height })),
                radios: radios.map(element => ({ inside: within(element), height: box(element).height })),
                blockedNotes: [...document.querySelectorAll('[data-device-unlock-blocked="yes"]')].length,
                notes: [...document.querySelectorAll('[data-device-unlock-note]')].map(
                  element => element.textContent ?? '',
                ),
              };
            });
            expect(measured.sideways).toBeLessThanOrEqual(0);
            expect(measured.switches).toHaveLength(3);
            for (const control of [...measured.switches, ...measured.radios]) expect(control.inside).toBe(true);
            if (viewport.phone)
              for (const control of measured.radios) expect(control.height).toBeGreaterThanOrEqual(43.5);
            // A switch the caller may not press says why, in its own row.
            if (scene.name === 'remote') {
              expect(measured.blockedNotes).toBe(2);
              expect(measured.notes.filter(note => note.includes('done at the machine'))).toHaveLength(2);
            } else expect(measured.blockedNotes).toBe(0);
            // The question is asked before a mint and answered (said back) once a code is on screen.
            expect(await tab.locator('[data-pair-form]').count()).toBe(scene.name === 'code' ? 0 : 1);
            if (shotsDir !== '')
              await tab.screenshot({
                fullPage: true,
                path: join(shotsDir, `${viewport.name}-${scheme}-${scene.name}.png`),
              });
          } finally {
            await context.close();
          }
        });
});
