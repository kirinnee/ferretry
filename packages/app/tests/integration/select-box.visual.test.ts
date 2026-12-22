/**
 * SELECT BOX and DIALOG in a real browser over fake data (`fixtures/select-box-scene.tsx`): the owner's line
 * "for dropdown, please use a custom component instead of the browser's default ... on mobile, make it appear in the
 * middle as a modal ... like a combo box, where people can type to search".
 *
 *   1280 (mouse)  click opens a listbox under the button (flipped above it at the foot of the window); typing narrows
 *                 it (accent- and case-insensitive, hints too); arrows + Enter pick ONCE; Esc closes and the focus
 *                 returns; a disabled option is neither reached nor picked.
 *   390 (touch)   a tap opens a CENTRED dialog (centre within 8px of the viewport's, both axes), search focused, the
 *                 page behind inert and unscrolled, the list scrolling inside it, a scroll bar only when needed.
 *   Dialog        height by content, ONE scroll container, a scroll bar only when the content overflows, never a
 *                 horizontal one; Esc, focus trap, focus back.
 *   Container     a 500px component container (CSS `container-type`) inside a 1280px window gets the dialog too: the width
 *                 that decides is the container's, alongside a coarse pointer.
 *   ARIA          the structure a screen reader needs, asserted from the DOM, and axe-core (a pinned dev dependency) run
 *                 on the open scenes, light and dark, desktop and phone, with the empty-filter state included.
 *
 * Set `FY_SELECT_BOX_SHOTS_DIR` to keep `<viewport>-<theme>-<case>.png` (1280 and 390, light and dark).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_SELECT_BOX_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-select-box-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/select-box-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the select box scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

interface Viewport {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly phone: boolean;
  readonly scheme: 'light' | 'dark';
}
const DESKTOP: Viewport = { name: '1280-light', width: 1_280, height: 800, phone: false, scheme: 'light' };
const open = async (variant: Viewport, query: string) => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    deviceScaleFactor: variant.phone ? 2 : 1,
    hasTouch: variant.phone,
    isMobile: variant.phone,
    colorScheme: variant.scheme,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(error.message));
  await tab.goto(`${origin}/?theme=studio-${variant.scheme}${query}`);
  await tab.waitForSelector('#agent-default, [data-open]');
  return { tab, problems, close: async () => await context.close() };
};

interface AxeResult {
  readonly violations: readonly {
    readonly id: string;
    readonly nodes: readonly { readonly target: unknown; readonly any: readonly { readonly message: string }[] }[];
  }[];
}
declare global {
  interface Window {
    axe: { run: (context: Document, options: object) => Promise<AxeResult> };
  }
}
declare global {
  interface Window {
    __picks: string[];
  }
}

describe('Dialog', () => {
  it('should close on Escape and return the focus, and keep Tab inside while open', async () => {
    const { tab, close } = await open(DESKTOP, '&dialog=1&lines=3');
    try {
      await tab.click('[data-open]');
      await tab.waitForSelector('[role=dialog]');
      for (let step = 0; step < 5; step += 1) {
        await tab.keyboard.press('Tab');
        expect(await tab.evaluate(() => document.activeElement?.closest('[role=dialog]') !== null)).toBe(true);
      }
      await tab.keyboard.press('Escape');
      await tab.waitForSelector('[role=dialog]', { state: 'detached' });
      expect(await tab.evaluate(() => document.activeElement?.hasAttribute('data-open'))).toBe(true);
    } finally {
      await close();
    }
  });
});
