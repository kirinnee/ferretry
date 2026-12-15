/**
 * A FERRET ROW'S MARK LINE SITS RIGHT UNDER ITS DIRECTORY, in a real browser over fake data (`fixtures/row-marks-scene.tsx`):
 * the real list with the `ferrets.list-row-mark` slot holding two panels that draw nothing for these ferrets (a "Moved to"
 * mark and a "Browser page" dot) and one that draws the quota ("5h 1% · wk 0%"). The empty panels must not leave a gap: the
 * quota line starts within a line's gap of the directory line, at the drawer's 390, 884 and 1280 widths.
 *
 * Set `FY_ROW_MARKS_SHOTS_DIR` to keep `<width>-row-marks.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_ROW_MARKS_SHOTS_DIR ?? '';

type Browser = Awaited<ReturnType<typeof sharedChromium>>;

/** The most air the quota line may have above it, in px: a line's own gap, not a stack of empty panels. */
const MAX_GAP = 6;

const WIDTHS = [
  { width: 390, height: 844, phone: true },
  { width: 884, height: 1_000, phone: false },
  { width: 1_280, height: 800, phone: false },
] as const;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-row-marks-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/row-marks-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the row marks scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

describe('a ferret row with empty mark panels', () => {
  for (const size of WIDTHS) {
    it(`${size.width}: the quota line starts right under the directory line`, async () => {
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: size.phone ? 2 : 1,
        hasTouch: size.phone,
        isMobile: size.phone,
      });
      try {
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-light`);
        await tab.waitForSelector('[data-quota-mark]');
        const boxes = await tab.evaluate(() => {
          const row = document.querySelector('[data-sbar-session]') as HTMLElement;
          const dir = row.querySelector('[data-sbar-dir]') as HTMLElement;
          const quota = row.querySelector('[data-quota-mark]') as HTMLElement;
          return {
            dirBottom: dir.getBoundingClientRect().bottom,
            quotaTop: quota.getBoundingClientRect().top,
            quotaHeight: quota.getBoundingClientRect().height,
            rowHeight: row.getBoundingClientRect().height,
          };
        });
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${size.width}-row-marks.png`) });
        expect(boxes.quotaTop - boxes.dirBottom).toBeLessThanOrEqual(MAX_GAP);
        expect(boxes.quotaTop - boxes.dirBottom).toBeGreaterThanOrEqual(0);
        expect(boxes.rowHeight).toBeLessThanOrEqual(boxes.quotaHeight + 60);
      } finally {
        await context.close();
      }
    });
  }
});
