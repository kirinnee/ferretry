/**
 * THE FERRET PAGE'S COMPOSER CAN SEND, in a real browser on a phone (390, light): the REAL `Composer` in the chat page's own column
 * structure (`fixtures/composer-send-scene.tsx`) over a fake daemon that records every send. Send is INSIDE the window, takes a real
 * click, and the click sends the typed words; no console error, nothing scrolls sideways.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser, Page } from 'playwright-core';

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-composer-send-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/composer-send-scene.tsx'],
    {
      cwd: packageRoot,
      stderr: 'pipe',
      stdout: 'pipe',
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the composer send scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  const { css, js } = await build();
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

/** A made-up picture: a coloured gradient with a letter, as a PNG, drawn in the page. */
const drawn = async (tab: Page, letter: string, hue: number): Promise<string> =>
  await tab.evaluate(
    async ([l, h]) => {
      const c = document.createElement('canvas');
      c.width = 320;
      c.height = 200;
      const g = c.getContext('2d') as CanvasRenderingContext2D;
      const grad = g.createLinearGradient(0, 0, 320, 200);
      grad.addColorStop(0, `hsl(${h}, 70%, 70%)`);
      grad.addColorStop(1, `hsl(${Number(h) + 60}, 60%, 45%)`);
      g.fillStyle = grad;
      g.fillRect(0, 0, 320, 200);
      g.fillStyle = '#fff';
      g.font = 'bold 90px sans-serif';
      g.fillText(String(l), 120, 130);
      const blob = await new Promise<Blob>(ok => c.toBlob(b => ok(b as Blob), 'image/png'));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let text = '';
      for (const b of bytes) text += String.fromCharCode(b);
      return btoa(text);
    },
    [letter, hue] as const,
  );

const addPicture = async (tab: Page, name: string, letter: string, hue: number): Promise<void> => {
  const picker = tab.locator('input[type="file"]:not([accept])').last();
  await picker.setInputFiles({
    name,
    mimeType: 'image/png',
    buffer: Buffer.from(await drawn(tab, letter, hue), 'base64'),
  });
};

/** What the picture numbers must show in a real browser: three made-up pictures in the composer, at the size the tab has now. */
const checkPictureNumbers = async (tab: Page, at: string): Promise<void> => {
  await addPicture(tab, 'garden.png', 'A', 120);
  await addPicture(tab, 'shed.png', 'B', 30);
  await addPicture(tab, 'fence.png', 'C', 250);
  await tab.waitForSelector('text=fence.png');
  await tab.waitForTimeout(300);
  const measured = await tab.evaluate(() => {
    const luminance = (css: string): number => {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const g = canvas.getContext('2d') as CanvasRenderingContext2D;
      g.fillStyle = css;
      g.fillRect(0, 0, 1, 1);
      const [r, gg, b] = [...g.getImageData(0, 0, 1, 1).data].map(value => {
        const x = value / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r as number) + 0.7152 * (gg as number) + 0.0722 * (b as number);
    };
    const ratio = (element: Element): number => {
      const style = getComputedStyle(element);
      const one = luminance(style.color);
      const two = luminance(style.backgroundColor);
      return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
    };
    const hit = document.querySelector<HTMLElement>('button[data-attachment-number="1"]');
    // The button is the place to touch; the number a person sees is the small pill inside it.
    const pill = hit?.firstElementChild as HTMLElement | null | undefined;
    const thumb = hit?.closest('li')?.querySelector<HTMLElement>('img, [data-attachment-thumb]');
    const start = document.querySelector<HTMLElement>('[data-composer-send]') ?? undefined;
    const pillBox = pill?.getBoundingClientRect();
    const hitBox = hit?.getBoundingClientRect();
    const startBox = start?.getBoundingClientRect();
    const thumbBox = thumb?.getBoundingClientRect();
    // What a finger finds: the middle of the small picture opens it, the tile's X is its own, the number's own centre is the number's.
    const middle = (element: Element | null | undefined): { x: number; y: number } | undefined => {
      const box = element?.getBoundingClientRect();
      return box === undefined ? undefined : { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    };
    const tile = hit?.closest('li');
    const open = tile?.querySelector<HTMLElement>('button[aria-label^="Open"]');
    const remove = tile?.querySelector<HTMLElement>('button[aria-label^="Remove"]');
    const strip = hit?.closest('ul');
    const found = (point: { x: number; y: number } | undefined): Element | null =>
      point === undefined ? null : document.elementFromPoint(point.x, point.y);
    const stripBox = strip?.getBoundingClientRect();
    return {
      pictureOpens: open?.contains(found(middle(thumb))) ?? false,
      removeIsFree: remove?.contains(found(middle(remove))) ?? false,
      numberIsTouched: hit?.contains(found(middle(pill))) ?? false,
      numberIsClipped:
        pillBox === undefined || stripBox === undefined
          ? true
          : pillBox.left < stripBox.left || pillBox.top < stripBox.top,
      viewport: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      startRight: startBox?.right ?? Number.POSITIVE_INFINITY,
      startLeft: startBox?.left ?? Number.NEGATIVE_INFINITY,
      pillSize: pillBox === undefined ? 0 : Math.max(pillBox.width, pillBox.height),
      hitSize: hitBox === undefined ? 0 : Math.min(hitBox.width, hitBox.height),
      pillRatio: pill === null || pill === undefined ? 0 : ratio(pill),
      startRatio: start === undefined ? 0 : ratio(start),
      overThumb:
        pillBox === undefined || thumbBox === undefined
          ? undefined
          : pillBox.right > thumbBox.left &&
            pillBox.left < thumbBox.right &&
            pillBox.bottom > thumbBox.top &&
            pillBox.top < thumbBox.bottom,
    };
  });
  expect(measured.scrollWidth, `${at}: the page is no wider than the screen`).toBeLessThanOrEqual(measured.viewport);
  expect(measured.startLeft, `${at}: Start is on the screen (left)`).toBeGreaterThanOrEqual(0);
  expect(measured.startRight, `${at}: Start is on the screen (right)`).toBeLessThanOrEqual(measured.viewport);
  expect(measured.pictureOpens, `${at}: a press on the small picture opens it`).toBe(true);
  expect(measured.removeIsFree, `${at}: the tile's X is its own`).toBe(true);
  expect(measured.numberIsTouched, `${at}: a press on the number is the number's`).toBe(true);
  expect(measured.numberIsClipped, `${at}: the row does not cut the number off at its top or left`).toBe(false);
  expect(measured.pillSize, `${at}: the number is drawn small: at most 24 px`).toBeLessThanOrEqual(24);
  expect(measured.hitSize, `${at}: its place to touch is at least 44 px`).toBeGreaterThanOrEqual(44);
  expect(measured.pillRatio, `${at}: the number reads: 4.5 : 1 or more`).toBeGreaterThanOrEqual(4.5);
  expect(measured.startRatio, `${at}: Start reads too`).toBeGreaterThanOrEqual(4.5);
  expect(measured.overThumb, `${at}: the number is not over the small picture`).not.toBe(true);
};

const FIELD = '.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable="true"]';

it('on a phone, Send is inside the window and sends the typed words', async () => {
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
  const errors: string[] = [];
  tab.on('pageerror', error => errors.push(error.message));
  tab.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  tab.setDefaultTimeout(8_000);
  try {
    await tab.goto(`${origin}/?theme=studio-light&compact=1`);
    await tab.waitForSelector('[data-composer-send]');
    await checkPictureNumbers(tab, 'the picture numbers at 390 light');
    await tab.locator(FIELD).first().click();
    await tab.keyboard.type('hello from the app');
    const seen = await tab.evaluate(() => {
      const send = document.querySelector('[data-composer-send]')?.getBoundingClientRect();
      return {
        window: { width: window.innerWidth, height: window.innerHeight },
        send: {
          top: send?.top ?? NaN,
          bottom: send?.bottom ?? NaN,
          left: send?.left ?? NaN,
          right: send?.right ?? NaN,
        },
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(seen.send.top, 'Send starts inside the window').toBeGreaterThanOrEqual(0);
    expect(seen.send.bottom, 'Send ends inside the window (not painted below the strip)').toBeLessThanOrEqual(
      seen.window.height,
    );
    expect(seen.send.left).toBeGreaterThanOrEqual(0);
    expect(seen.send.right).toBeLessThanOrEqual(seen.window.width);
    expect(seen.overflow, 'nothing scrolls sideways').toBeLessThanOrEqual(0);
    await tab.click('[data-composer-send]');
    await tab.waitForFunction(() => (window as unknown as { __sent: unknown[] }).__sent.length >= 1);
    const sent = await tab.evaluate(() => (window as unknown as { __sent: { message: string }[] }).__sent);
    expect(sent.map(entry => entry.message)).toEqual(['hello from the app']);
    // The same, at 1280 in the dark: the composer of a desktop page.
    await tab.setViewportSize({ width: 1_280, height: 1_000 });
    await tab.emulateMedia({ colorScheme: 'dark' });
    await tab.goto(`${origin}/?theme=studio-dark`);
    await tab.waitForSelector('[data-composer-send]');
    await checkPictureNumbers(tab, 'the picture numbers at 1280 dark');
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
