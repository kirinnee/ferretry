/**
 * THE WORKING LINE'S BUSY MARK SPINS IN PLACE, in every style pack, in a real browser (`fixtures/live-activity-spin-scene.tsx`).
 * The owner: "why does it bounce and not spin?" The mark is turned by `transform: rotate()`; a second `transform` on the same
 * element (the line's baseline nudge) is interpolated WITH the turn instead of staying put, so the ring wobbles. The mark's
 * bounding-box centre is sampled over many animation frames and may not move (more than 0.5px fails), under normal and
 * reduced motion.
 */
import { readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cells, fullGrid, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
// The style packs the app ships: one folder each (the list is read, never copied, so a new pack is tested the day it lands).
const PACKS = readdirSync(resolve(packageRoot, '../../../../../app/src/theme/packs/style'), { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
  .sort();

type Browser = Awaited<ReturnType<typeof sharedChromium>>;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-live-spin-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/live-activity-spin-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the live-activity scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

/** How far the mark's bounding-box centre may wander, in px. */
const TOLERANCE = 0.5;

/**
 * The look grid: every pack is a nightly cell (FY_VISUAL_GRID=full). The default run keeps the two packs whose ring is most unlike
 * the rest, and BOTH motions (reduced motion is behaviour, not grid). The grid has no width or scheme, so `cells()` has nothing to sample.
 */
const RISKIEST = ['pixel', 'hud'];
const SAMPLED_PACKS = fullGrid()
  ? PACKS
  : [...PACKS].sort((a, b) => Number(!RISKIEST.includes(a)) - Number(!RISKIEST.includes(b))).slice(0, 2);

describe('the working line’s busy mark', () => {
  it('reads the packs the app ships', () => {
    expect(PACKS.length).toBeGreaterThan(10);
    expect(PACKS).toContain('studio');
  });

  for (const motion of ['normal', 'reduced'] as const)
    for (const pack of SAMPLED_PACKS)
      it(`${pack} (${motion} motion): the ring spins in place — its centre does not move`, async () => {
        const context = await browser.newContext({ viewport: { width: 480, height: 200 } });
        try {
          const tab = await context.newPage();
          tab.setDefaultTimeout(8_000);
          await tab.goto(`${server?.url.origin ?? ''}/?style=${pack}${motion === 'reduced' ? '&motion=reduced' : ''}`);
          await tab.waitForSelector('.fy-live-activity .fy-spinner');
          const centres = await tab.evaluate(
            () =>
              new Promise<{ x: number; y: number }[]>(done => {
                const mark = document.querySelector('.fy-live-activity .fy-spinner') as Element;
                const samples: { x: number; y: number }[] = [];
                const frame = () => {
                  const box = mark.getBoundingClientRect();
                  samples.push({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
                  if (samples.length < 90) requestAnimationFrame(frame);
                  else done(samples);
                };
                requestAnimationFrame(frame);
              }),
          );
          if (motion === 'reduced') {
            const animation = await tab.evaluate(
              () => getComputedStyle(document.querySelector('.fy-live-activity .fy-spinner') as Element).animationName,
            );
            expect(animation, `${pack}: reduced motion swaps the turning ring for the pulse`).toBe('fy-spinner-pulse');
          }
          const first = centres[0] as { x: number; y: number };
          const drift = Math.max(...centres.map(c => Math.hypot(c.x - first.x, c.y - first.y)));
          expect(drift, `${pack}: the ring’s centre drifted ${drift.toFixed(2)}px`).toBeLessThanOrEqual(TOLERANCE);
        } finally {
          await context.close();
        }
      });
});
