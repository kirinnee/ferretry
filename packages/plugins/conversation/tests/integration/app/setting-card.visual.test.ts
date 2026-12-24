/**
 * A SETTING ASKED FOR IN THE CHAT, in a real browser: every control is a finger wide, nothing scrolls sideways on a phone or a
 * desktop, a press moves nothing under the card, and a keyboard goes on to Undo. The scene (`fixtures/setting-card-scene.tsx`)
 * is the real card over settings held in memory. `FY_SETTING_CARD_SHOTS_DIR` writes the pictures.
 */
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
const shots = process.env['FY_SETTING_CARD_SHOTS_DIR'];

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-setting-card-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/setting-card-scene.tsx'],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the setting card scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(html, { headers: { 'content-type': 'text/html' } }),
  });
  browser = await sharedChromium();
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

it.each([
  [390, 'light'],
  [390, 'dark'],
  [1280, 'light'],
  [1280, 'dark'],
] as const)(
  'at %i, %s: finger-wide controls, no sideways scroll, no jump at the press, focus on Undo',
  async (width, mode) => {
    const context = await browser.newContext({ viewport: { width, height: 1500 }, colorScheme: mode });
    try {
      const tab = await context.newPage();
      const errors: string[] = [];
      tab.on('pageerror', error => errors.push(error.message));
      await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-${mode}`);
      const one = tab.locator('[data-scene="one"]');
      await one.getByRole('button', { name: 'Use 1.0x' }).waitFor();
      if (shots !== undefined) await tab.screenshot({ path: join(shots, `offer-${String(width)}-${mode}.png`) });

      const small = await tab.locator('.fy-setting-card button, .fy-setting-card a').evaluateAll(all =>
        all
          .map(each => ({ text: each.textContent ?? '', box: each.getBoundingClientRect() }))
          .filter(({ box }) => box.height < 44 || box.width < 44)
          .map(({ text }) => text),
      );
      expect(small).toEqual([]);

      const under = one.locator('.fy-scene-after');
      const before = await under.boundingBox();
      await one.getByRole('button', { name: 'Use 1.0x' }).focus();
      await tab.keyboard.press('Enter');
      const undo = one.getByRole('button', { name: 'Undo' });
      await undo.waitFor();
      expect(await undo.evaluate(each => each === document.activeElement)).toBe(true);
      expect((await under.boundingBox())?.y).toBe(before?.y as number);

      const several = tab.locator('[data-scene="several"]');
      await several.getByRole('button', { name: 'Use these' }).click();
      await several.getByRole('button', { name: 'Undo' }).waitFor();
      expect(await tab.evaluate(() => (window as unknown as { __values: Record<string, string> }).__values)).toEqual({
        'look.mode': 'dark',
        'look.text-size': 'large',
        'voice.speed': '1.0',
        'voice.voice': 'best',
      });
      if (shots !== undefined) await tab.screenshot({ path: join(shots, `kept-${String(width)}-${mode}.png`) });

      expect(
        await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  },
  60_000,
);
