import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(90_000);
let directory = '';
let server: ReturnType<typeof Bun.serve>;
const SHOTS = process.env.FY_SHOTS_DIR ?? join(tmpdir(), 'fy-requests-window-shots');

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'fy-requests-window-'));
  mkdirSync(SHOTS, { recursive: true });
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(import.meta.dir, 'fixtures/requests-window-scene.tsx'),
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`Scene build failed: ${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { js: string; css: string };
  const [js, css] = await Promise.all([readFile(manifest.js, 'utf8'), readFile(manifest.css, 'utf8')]);
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: request =>
      new URL(request.url).pathname === '/scene.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(
            `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/scene.js"></script></body></html>`,
            { headers: { 'content-type': 'text/html' } },
          ),
  });
}, 180_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { recursive: true, force: true });
});

const shot = async (name: string, query: string, size: { width: number; height: number }, typed: boolean) => {
  const browser = await sharedChromium();
  const context = await browser.newContext({ viewport: size });
  try {
    const page = await context.newPage();
    await page.goto(`${server.url.origin}/?${query}`);
    // A change of the person's own opens only where they pressed: this is that press.
    if (query.includes('own=1')) await page.click('[data-save]');
    if (typed) {
      await page.focus('[data-box]');
      await page.keyboard.type('Please look at the garden photo');
    }
    await page.waitForSelector('[data-requests-modal]', { timeout: 15_000 });
    await page.waitForTimeout(700);
    // The cursor is still in the box and the page behind is not inert.
    const state = await page.evaluate(() => ({
      focus: document.activeElement?.hasAttribute('data-box') === true,
      onAllow: document.activeElement?.hasAttribute('data-held-change-allow') === true,
      inert: [...document.body.children].some(node => node.hasAttribute('inert')),
      live: !document.querySelector('[data-requests-modal]')?.hasAttribute('inert'),
    }));
    await page.screenshot({ path: join(SHOTS, `${name}.png`) });
    return state;
  } finally {
    await context.close();
  }
};

describe('the Requests window that comes by itself', () => {
  it('stands low over the page, takes no cursor and leaves the page live (390 and 1280)', async () => {
    const a = await shot('390-ferret-1of3', 'many=3', { width: 390, height: 844 }, true);
    const b = await shot('390-own-change', 'own=1', { width: 390, height: 844 }, false);
    const c = await shot('1280-ferret-1of3', 'many=3', { width: 1280, height: 800 }, true);
    const d = await shot('1280-dark-own', 'own=1&theme=studio-dark', { width: 1280, height: 800 }, false);
    // Keyboard open on a phone: a short visible box.
    const f = await shot('390-also-own-save', 'many=1&also=1', { width: 390, height: 844 }, false);
    expect(f.inert).toBe(false);
    const e = await shot('390-keyboard-open', 'many=3', { width: 390, height: 420 }, true);
    for (const state of [a, c, e]) expect(state).toMatchObject({ focus: true, inert: false, live: true });
    // A person's own change is a real modal in the middle: the page is dimmed and the focus is on the window, never on Allow.
    for (const state of [b, d]) expect(state).toMatchObject({ focus: false, onAllow: false });
  });

  it('one Request says no count, also after Later and opened again from the bar (390)', async () => {
    const browser = await sharedChromium();
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const page = await context.newPage();
      await page.goto(`${server.url.origin}/?many=1`);
      await page.waitForSelector('[data-requests-modal]', { timeout: 15_000 });
      await page.waitForTimeout(700);
      await page.click('[data-requests-later]');
      await page.waitForSelector('[data-requests-bar-open]', { timeout: 5_000 });
      await page.click('[data-requests-bar-open]');
      await page.waitForSelector('[data-requests-modal]', { timeout: 5_000 });
      await page.waitForTimeout(700);
      expect(await page.evaluate(() => document.querySelector('[data-requests-more]')?.textContent ?? '')).toBe('');
      await page.screenshot({ path: join(SHOTS, '390-one-after-later.png') });
    } finally {
      await context.close();
    }
  });
});
