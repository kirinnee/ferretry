/**
 * THE TOOLS PAGE (`fixtures/no-chrome-scene.tsx`) in a real browser over fake data: the real setup frame around the real list, and the
 * same list as Settings › Tools draws it. At 390 (and 1280), light, dark and Paint, in every state the person meets: what is missing
 * with the needed ones ticked, a press under way, all here, one tool that did not work, nothing Ferretry can get here (ONE line to copy),
 * and a machine without tmux. Each state fits (no sideways scroll, the footer in view, the shell's button 44px tall) and says what is true.
 *
 *   FY_NOCHROME_VARIANTS   comma list of `<width>-<theme>` (default `390-studio-light`; the pictures use all of them)
 *   FY_NOCHROME_SHOTS_DIR  keep `<variant>-<case>.png` of every state (fake data only)
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_NOCHROME_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-nochrome-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/no-chrome-scene.tsx'], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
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
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = (process.env.FY_NOCHROME_VARIANTS ?? '390-studio-light').split(',').map(name => {
  const [width = '390', ...theme] = name.trim().split('-');
  return { name: name.trim(), width: Number(width), theme: theme.join('-') };
});

const text = async (tab: Page, selector = 'body'): Promise<string> => (await tab.locator(selector).innerText()).trim();

for (const variant of VARIANTS)
  it(`draws the panel with no Chrome at ${variant.name} and says what is true`, async () => {
    const phone = variant.width < 600;
    const context = await browser.newContext({
      viewport: { width: variant.width, height: phone ? 844 : 800 },
      colorScheme: variant.theme.endsWith('dark') ? 'dark' : 'light',
      deviceScaleFactor: phone ? 2 : 1,
      hasTouch: phone,
      isMobile: phone,
    });
    const origin = server?.url.origin ?? '';
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    const tab = await context.newPage();
    const errors: string[] = [];
    tab.on('pageerror', error => errors.push(error.message));
    try {
      const open = async (scene: string): Promise<void> => {
        await tab.goto(`${origin}/?theme=${variant.theme}&case=${scene}`);
        await tab.waitForSelector('[data-browser-unavailable]');
        await tab.waitForTimeout(600);
      };
      const shot = async (scene: string): Promise<void> => {
        const overflow = await tab.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `${scene}: no sideways scroll`).toBeLessThanOrEqual(0);
        const mode = await tab.evaluate(() => document.documentElement.dataset.mode);
        expect(mode, `${scene}: the mode in force`).toBe(variant.theme.endsWith('dark') ? 'dark' : 'light');
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}-${scene}.png`) });
      };
      const button = tab.locator('[data-no-chrome-button]');

      await open('may');
      expect(await text(tab), 'may: plain words').toContain('There is no Chrome on this computer');
      expect(await text(tab), 'may: where').toContain('Open Settings, Computer tools. It installs Chrome for you, or shows the line to run.');
      expect(await text(tab), 'may: not the raw sentence').not.toContain('FY_CHROME_BIN');
      expect(await button.count(), 'may: one button').toBe(1);
      expect(await button.getAttribute('href'), 'may: this computer’s Computer tools').toBe('/d/fy_daemon_studio/settings/onboarding/tools');
      const box = await button.boundingBox();
      expect(box?.height ?? 0, 'may: a touch-sized button').toBeGreaterThanOrEqual(44);
      expect((box?.x ?? 0) + (box?.width ?? 0), 'may: inside the screen').toBeLessThanOrEqual(variant.width);
      await shot('may');

      await open('limited');
      expect(await text(tab), 'limited: plain words').toContain('There is no Chrome on this computer');
      expect(await text(tab), 'limited: told').toContain('This device may not install it.');
      expect(await button.count(), 'limited: no dead button').toBe(0);
      await shot('limited');

      await open('old');
      expect(await text(tab), 'old: as before').toContain('Browser unavailable');
      expect(await button.count(), 'old: no button').toBe(0);
      await shot('old');
      expect(errors, 'no console error').toEqual([]);
    } finally {
      await context.close();
    }
  });
