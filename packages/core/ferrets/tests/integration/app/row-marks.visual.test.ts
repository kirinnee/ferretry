/**
 * A FERRET ROW'S MARKS SIT ON ITS ONE TITLE LINE, in a real browser over fake data (`fixtures/row-marks-scene.tsx`):
 * the real list with the `ferrets.list-row-mark` slot holding two panels that draw nothing for these ferrets (a "Moved to"
 * mark and a "Browser page" dot) and one that draws the quota ("5h 1% · wk 0%"). The empty panels must not leave a gap or a
 * second line: the quota is on the title's own line (same vertical centre) and the row is one line tall, at the drawer's
 * 390, 884 and 1280 widths.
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

/** The tallest a one-line row may be, in px: a line plus its padding (the phone keeps its 44px touch floor). */
const MAX_ROW = 48;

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
    it(`${size.width}: the quota sits on the title line and the row is one line`, async () => {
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
          const name = row.querySelector('.fy-sbar__name') as HTMLElement;
          const quota = row.querySelector('[data-quota-mark]') as HTMLElement;
          const centre = (node: HTMLElement) =>
            (node.getBoundingClientRect().top + node.getBoundingClientRect().bottom) / 2;
          return {
            apart: Math.abs(centre(name) - centre(quota)),
            hasDir: row.querySelector('[data-sbar-dir]') !== null,
            rowHeight: row.getBoundingClientRect().height,
          };
        });
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${size.width}-row-marks.png`) });
        expect(boxes.apart).toBeLessThanOrEqual(3);
        expect(boxes.hasDir, 'the folder is the group’s own: nothing repeats it').toBe(false);
        expect(boxes.rowHeight).toBeLessThanOrEqual(MAX_ROW);
      } finally {
        await context.close();
      }
    });
  }
});
