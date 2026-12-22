/**
 * LINKED HOSTS in Settings › Devices, in a real browser on a phone and a desktop, light and dark, over fake data
 * (`fixtures/linked-hosts-scene.tsx`): the list fits the screen with no sideways scroll, a long host name wraps inside its row,
 * every Revoke is a 44px target, and Revoke opens the consequence strip beside the row. Set `FY_HOSTS_SHOTS_DIR` to keep
 * `<viewport>-<scheme>-<state>.png`.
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
const shotsDir = process.env.FY_HOSTS_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-hosts-scene-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/linked-hosts-scene.tsx'],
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
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

describe('Linked hosts in Settings', () => {
  for (const viewport of sampledEntries(VIEWPORTS))
    for (const scheme of schemesAt(VIEWPORTS, viewport))
      it(`fits, wraps a long name and opens the revoke strip (${viewport.name}, ${scheme})`, async () => {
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
          await tab.goto(`${origin}/?theme=studio-${scheme}`);
          await tab.waitForSelector('[data-linked-host]', { timeout: 15_000 });
          const measured = await tab.evaluate(() => {
            const scroller = document.querySelector('[data-scene-scroll]') as HTMLElement;
            const rows = [...document.querySelectorAll('[data-linked-host]')] as HTMLElement[];
            const buttons = [...document.querySelectorAll('[data-linked-host-revoke]')] as HTMLElement[];
            return {
              rows: rows.length,
              sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              scrollerSideways: scroller.scrollWidth - scroller.clientWidth,
              rowsPastEdge: rows.filter(row => row.getBoundingClientRect().right > window.innerWidth + 0.5).length,
              smallTargets: buttons.filter(button => button.getBoundingClientRect().height < 43.5).length,
              buttons: buttons.length,
            };
          });
          expect(measured.rows).toBe(3);
          expect(measured.buttons).toBe(3);
          expect(measured.sideways).toBeLessThanOrEqual(0);
          expect(measured.scrollerSideways).toBeLessThanOrEqual(0);
          expect(measured.rowsPastEdge).toBe(0);
          expect(measured.smallTargets).toBe(0);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-list.png`) });

          await tab.click('[data-linked-host-revoke="host-b"]');
          await tab.waitForSelector('[data-linked-host-revoke="host-b"][aria-expanded="true"]');
          const strip = await tab.evaluate(() => {
            const box = document.querySelector('[data-linked-host-confirming]') as HTMLElement;
            const inside = [box, ...box.querySelectorAll('*')] as HTMLElement[];
            return {
              sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              pastEdge: inside.filter(node => node.getBoundingClientRect().right > window.innerWidth + 0.5).length,
              clipped: inside.filter(
                node => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible',
              ).length,
              overflowing: inside.filter(node => node.scrollWidth > node.clientWidth + 1).length,
            };
          });
          expect(strip.sideways).toBeLessThanOrEqual(0);
          expect(strip.pastEdge).toBe(0);
          expect(strip.clipped).toBe(0);
          expect(strip.overflowing).toBe(0);
          expect(await tab.textContent('body')).toContain('cannot link again until you pair it with a new code');
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-revoke.png`) });
        } finally {
          await context.close();
        }
      });

  it('says an empty list and an unreadable one apart', async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 600 } });
    const origin = server?.url.origin ?? '';
    const tab = await context.newPage();
    try {
      await tab.goto(`${origin}/?theme=studio-light&failed=1`);
      await tab.waitForSelector('[data-scene-ready]');
      await tab.waitForSelector('[data-linked-hosts-failure]', { timeout: 10_000 });
      expect(await tab.textContent('body')).not.toContain('No hosts');
    } finally {
      await context.close();
    }
  });
});
