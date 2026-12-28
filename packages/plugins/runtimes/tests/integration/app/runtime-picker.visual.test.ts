/**
 * THE RUNTIME PICKER ON A PHONE, in a real browser (one test, the rest of the old matrix is deleted): the scene
 * (`fixtures/runtime-picker-scene.tsx`) is the REAL picker panel on the composer's status line over a fake daemon. A tap on the model
 * readout opens the bottom sheet wholly inside the window with the model, thinking and speed lists, a pick is SENT to the daemon and
 * shown on the readout, nothing scrolls sideways and the page logs no error.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;

type Browser = Awaited<ReturnType<typeof sharedChromium>>;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-runtime-picker-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/runtime-picker-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the runtime picker scene did not build (${code}):\n${stderr}\n${stdout}`);
  const built = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const [css, js] = [await readFile(built.css, 'utf8'), await readFile(built.js, 'utf8')];
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

it('a tap opens the sheet inside the window, and a pick is sent', async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: 'light',
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  const errors: string[] = [];
  tab.on('pageerror', error => errors.push(error.message));
  tab.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  try {
    await tab.goto(`${origin}/?theme=studio-light&compact=1`);
    await tab.waitForSelector('[data-runtime-chip]');
    await tab.click('[data-runtime-chip="model"]');
    await tab.waitForSelector('[data-runtime-popover] [role="menuitemradio"]');
    // The sheet slides up: wait until it has come to rest at the bottom edge (its own animation), then measure it.
    await tab.waitForFunction(() => {
      const sheet = document.querySelector('[data-bottom-sheet] [role="dialog"]')?.getBoundingClientRect();
      return sheet !== undefined && Math.abs(sheet.bottom - window.innerHeight) <= 2;
    });
    const seen = await tab.evaluate(() => {
      const sheet = document.querySelector('[data-bottom-sheet] [role="dialog"]')?.getBoundingClientRect();
      return {
        sheets: document.querySelectorAll('[data-bottom-sheet]').length,
        sheetBottom: sheet?.bottom ?? Number.NaN,
        sheetLeft: sheet?.left ?? Number.NaN,
        sheetRight: sheet?.right ?? Number.NaN,
        windowHeight: window.innerHeight,
        windowWidth: window.innerWidth,
        menus: document.querySelectorAll('[data-runtime-popover] [role="menu"]').length,
      };
    });
    expect(seen.menus, "only the pressed chip's own list (model), not all three").toBe(1);
    expect(seen.sheets, 'a bottom sheet on a phone').toBe(1);
    expect(Math.abs(seen.sheetBottom - seen.windowHeight), 'docked to the bottom edge').toBeLessThanOrEqual(2);
    expect(seen.sheetLeft, 'inside the window').toBeGreaterThanOrEqual(0);
    expect(seen.sheetRight, 'inside the window').toBeLessThanOrEqual(seen.windowWidth);
    const before = await tab.evaluate(() => (window as unknown as { __asked: string[] }).__asked.length);
    await tab.click('[data-runtime-list="model"] [role="menuitemradio"]:has-text("Sonnet 5.5")');
    await tab.waitForFunction(
      () => document.querySelector('[data-runtime-chip="model"]')?.textContent === 'Sonnet 5.5',
    );
    const asked = await tab.evaluate(() => (window as unknown as { __asked: string[] }).__asked.slice());
    expect(
      asked.slice(before).some(route => !route.startsWith('GET ')),
      `the pick went to the daemon (asked: ${asked.join(', ')})`,
    ).toBe(true);
    const overflow = await tab.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
    expect(errors, 'no console error').toEqual([]);
  } finally {
    await context.close();
  }
});
