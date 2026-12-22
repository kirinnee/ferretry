/**
 * STOPPING A JOB, in a real browser over fake data (`fixtures/jobs-stop-scene.tsx`: the real jobs section and shared
 * dialog), at 390 and 1280 px, light and dark: every running job has a 44 px Stop beside its row, nothing scrolls sideways,
 * and Stop on a job a ferret waits on asks once ("Keep it" first and focused, "Stop" second).
 *
 * Set `FY_JOBS_STOP_SHOTS_DIR` to keep `jobs-<width>-<mode>.png` and `jobs-ask-<width>-<mode>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const shotsDir = process.env.FY_JOBS_STOP_SHOTS_DIR ?? '';
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-jobs-stop-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(import.meta.dir, 'fixtures/jobs-stop-scene.tsx'),
    ],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the jobs scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg" style="margin:0"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

// The default run samples phone-light and desktop-dark; `FY_VISUAL_GRID=full` runs every cell. Every state still runs.
const CELLS = cells(
  (
    [
      [390, 844],
      [1_280, 800],
    ] as const
  ).flatMap(([width, height]) => (['light', 'dark'] as const).map(mode => ({ width, height, scheme: mode, mode }))),
);
for (const { width, height, mode } of CELLS)
  describe(`jobs stop ${width} ${mode}`, () => {
    it('shows a 44px Stop on each running job and asks once for the one a ferret waits on', async () => {
      const browser = await sharedChromium();
      const phone = width < 768;
      const context = await browser.newContext({
        viewport: { width, height },
        colorScheme: mode,
        deviceScaleFactor: phone ? 2 : 1,
        hasTouch: phone,
        isMobile: phone,
        reducedMotion: 'reduce',
      });
      try {
        const tab = await context.newPage();
        await tab.goto(`${server?.url.origin}/?theme=studio-${mode}`);
        await tab.waitForSelector('[data-job]');
        await tab.addStyleTag({
          content: '*,*::before,*::after{transition:none!important;animation:none!important}',
        });
        expect(await tab.locator('[data-job-stop]').count(), 'only the two running jobs').toBe(2);
        const heights = await tab
          .locator('[data-job-stop]')
          .evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().height));
        for (const h of heights) expect(h).toBeGreaterThanOrEqual(44);
        expect(
          await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        ).toBeLessThanOrEqual(0);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `jobs-${width}-${mode}.png`) });
        await tab.click('[data-job-stop="aaaaaaaaaaa1"]');
        await tab.waitForSelector('.fy-dialog__panel');
        const seen = await tab.evaluate(() => ({
          foot: [...document.querySelectorAll('.fy-dialog__foot button')].map(node => node.textContent),
          focused: document.activeElement?.hasAttribute('data-close-ask-keep') ?? false,
          right: (document.querySelector('.fy-dialog__panel') as HTMLElement).getBoundingClientRect().right,
        }));
        expect(seen.foot).toEqual(['Keep it', 'Stop']);
        expect(seen.focused).toBe(true);
        expect(seen.right).toBeLessThanOrEqual(width);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `jobs-ask-${width}-${mode}.png`) });
      } finally {
        await context.close();
      }
    });
  });
