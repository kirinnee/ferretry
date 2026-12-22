/**
 * THE MAP STYLE ROW stays inside its panel (`fixtures/map-style-scene.tsx`): at 390, 884 and 1280 wide, in the panel the
 * Settings list and the drawer leave at that width, at the default text size and enlarged, with the key box empty and
 * with a stored key. Nothing of the row may cross the row's own box or the screen (the Fold's 884 px showed "Save key"
 * cut off and the (i) beyond the edge).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';
import { caseLanes } from './support/case-lanes.ts';

/** Four pages at a time: the cases of this file run concurrently, each in its own context. */
const lane = caseLanes(4);

setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-map-style-row-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/map-style-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the map style scene did not build (${code}):\n${stderr}\n${stdout}`);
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
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

/** The window, and the panel the Settings list (and the drawer, on a Fold) leave for the page. */
const CASES = [
  { panel: 330, width: 390 },
  { panel: 360, width: 884 },
  { panel: 480, width: 884 },
  { panel: 700, width: 1_280 },
] as const;
const SCALES = ['1', '1.5'] as const;
const VIEWS = ['setting', 'setting-key'] as const;

describe('map style row — fits its panel', () => {
  for (const { panel, width } of CASES)
    for (const scale of SCALES)
      for (const view of VIEWS)
        it.concurrent(`keeps every part inside the row, ${width}px window, ${panel}px panel, text ×${scale}, ${view}`, async () => {
          const release = await lane();
          const context = await browser.newContext({ viewport: { height: 900, width } });
          try {
            const tab = await context.newPage();
            await tab.goto(`${server?.url.origin ?? ''}/?view=${view}&panel=${panel}&scale=${scale}`);
            await tab.waitForSelector('[data-map-style-row]');
            await settled(tab);
            const escapes = await tab.evaluate(() => {
              const row = document.querySelector('[data-setting-row="Map style"]') as HTMLElement;
              const box = row.getBoundingClientRect();
              const out: string[] = [];
              for (const element of row.querySelectorAll<HTMLElement>('*')) {
                const rect = element.getBoundingClientRect();
                if (rect.width === 0 || rect.height === 0) continue;
                if (rect.left < box.left - 0.5 || rect.right > box.right + 0.5 || rect.right > window.innerWidth + 0.5)
                  out.push(
                    `${element.tagName.toLowerCase()}[${element.getAttribute('data-map-style-key') ?? element.getAttribute('data-setting-info') ?? element.className.toString().slice(0, 30)}] ${Math.round(rect.left)}–${Math.round(rect.right)} outside ${Math.round(box.left)}–${Math.round(box.right)}`,
                  );
              }
              return { out, scroll: row.scrollWidth - row.clientWidth };
            });
            expect(escapes.out).toEqual([]);
            expect(escapes.scroll).toBeLessThanOrEqual(0);
            expect(
              await tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
            ).toBeLessThanOrEqual(0);
          } finally {
            await context.close();
            release();
          }
        });
});
