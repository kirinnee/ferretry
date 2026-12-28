/**
 * THE MESSAGE BOX OF A FIRST MESSAGE, in a real browser. The REAL New ferret page with the REAL Conversation box in its
 * `ferrets.message-box` slot (`fixtures/message-box-scene.tsx`), over a daemon that answers from memory. At 390 and 1440, light and dark:
 * the page shows ONE box and ONE Start; a file added with the plus is a chip; Enter makes a new line and starts nothing; the send starts
 * ONE ferret with the files inline; a refused start keeps its sentence, the words and the files, and the second press is the SAME request.
 * Set FY_BOX_SHOTS_DIR to keep pictures. Made-up words only.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const SHOTS = process.env['FY_BOX_SHOTS_DIR'];

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-message-box-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/message-box-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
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
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
  if (SHOTS !== undefined) await mkdir(SHOTS, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '1280', width: 1_280, height: 1_000, phone: false },
  { name: '390', width: 390, height: 900, phone: true },
] as const;
type Variant = (typeof VARIANTS)[number];

const LOOKS = [
  { name: 'studio', query: (_scheme: string) => '' },
  { name: 'paint', query: (scheme: string) => `&style=paint&palette=watercolour&mode=${scheme}` },
] as const;

const BOX = '[data-new-ferret-composer] textarea';

interface Recorded {
  route: string;
  headers: Record<string, string> | undefined;
  body: unknown;
}

const withPage = async (
  variant: Variant,
  scheme: 'light' | 'dark',
  query: string,
  run: (tab: Page) => Promise<void>,
): Promise<void> => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    colorScheme: scheme,
    deviceScaleFactor: variant.phone ? 2 : 1,
    hasTouch: variant.phone,
    isMobile: variant.phone,
  });
  try {
    const origin = server?.url.origin ?? '';
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    const tab = await context.newPage();
    tab.setDefaultTimeout(15_000);
    const errors: string[] = [];
    tab.on('console', message => {
      if (message.text().startsWith('PANEL#')) console.log(message.text());
    });
    tab.on('pageerror', error => {
      console.log(`PAGEERROR:${error.message.slice(0, 300)}`);
      errors.push(error.message);
    });
    await tab.goto(`${origin}/?theme=studio-${scheme}${query}`);
    await tab.waitForSelector(BOX);
    await run(tab);
    expect(errors, 'no console error').toEqual([]);
  } finally {
    await context.close();
  }
};

const shot = async (tab: Page, name: string, variant: Variant, scheme: string): Promise<void> => {
  if (SHOTS !== undefined)
    await tab.screenshot({ path: join(SHOTS, `${name}-${variant.name}-${scheme}.png`), fullPage: true });
};

const starts = async (tab: Page): Promise<Recorded[]> =>
  await tab.evaluate(() =>
    (window as unknown as { __calls: Recorded[] }).__calls.filter(call => call.route === 'POST /v1/ferrets'),
  );

const fill = async (tab: Page): Promise<void> => {
  await tab.fill('#fy-new-ferret-runtime', 'claude-default');
  await tab.fill('#fy-new-ferret-folder', '/work/garden');
};

const addFile = async (tab: Page, name: string, content: string): Promise<void> => {
  const picker = tab.locator('input[type="file"]:not([accept])').last();
  await picker.setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) });
};

/** The whole matrix (both looks, both widths, light and dark) runs only when pictures are asked for; the checks run one phone/light and one desktop/dark corner. */
const runs = (variant: Variant, scheme: string, look: (typeof LOOKS)[number]): boolean =>
  SHOTS !== undefined ||
  (variant.name === '390' && scheme === 'light' && look.name === 'studio') ||
  (variant.name === '1280' && scheme === 'dark' && look.name === 'paint');

describe('New ferret: the shared message box', () => {
  for (const variant of VARIANTS) {
    for (const scheme of ['light', 'dark'] as const)
      for (const look of LOOKS.filter(each => runs(variant, scheme, each))) {
        it(`${look.name} ${variant.name} ${scheme}: one box and one Start; a file is a chip; Enter is a new line; the send starts one ferret with the file inline`, () =>
          withPage(variant, scheme, look.query(scheme), async tab => {
            expect(
              await tab.locator('#fy-new-ferret-prompt').count(),
              'today’s textarea is not drawn beside the box',
            ).toBe(0);
            expect(
              await tab.getByRole('button', { name: 'Start ferret' }).count(),
              'ONE Start on the page: the page’s own',
            ).toBe(1);
            expect(await tab.locator('[data-composer-send]').count(), 'the box carries no arrow of its own').toBe(0);
            await fill(tab);
            await tab.fill(BOX, 'Look at the notes');
            await addFile(tab, 'notes.txt', 'abc');
            await tab.waitForSelector('text=notes.txt');
            await tab.getByRole('button', { name: 'Start ferret' }).waitFor({ state: 'visible' });
            // The picture is taken when Start can be pressed (a pale, disabled Start is not the look).
            await tab.waitForFunction(() =>
              [...document.querySelectorAll('button')].some(
                b => b.textContent?.trim() === 'Start ferret' && !b.disabled,
              ),
            );
            // Start's fill fades from the outline to the primary look when it becomes pressable: the picture waits for the fade to end.
            if (SHOTS !== undefined) await tab.waitForTimeout(800);
            await shot(tab, `box-with-file-${look.name}`, variant, scheme);
            // Enter makes a new line and starts nothing.
            await tab.focus(BOX);
            await tab.keyboard.press('End');
            await tab.keyboard.press('Enter');
            await tab.keyboard.type('and the list');
            expect(await tab.inputValue(BOX)).toBe('Look at the notes\nand the list');
            expect(await starts(tab), 'Enter started nothing').toHaveLength(0);
            await tab.keyboard.press('Control+Enter');
            await tab.waitForFunction(() => window.location.pathname !== '/d/fake/new');
            const sent = await starts(tab);
            expect(sent).toHaveLength(1);
            expect(sent[0]?.body).toMatchObject({
              prompt: 'Look at the notes\nand the list',
              initialAttachments: [{ filename: 'notes.txt', mime: 'text/plain', base64: 'YWJj' }],
            });
            const widths = await tab.evaluate(() => ({
              scroll: document.documentElement.scrollWidth,
              client: document.documentElement.clientWidth,
            }));
            expect(widths.scroll, 'the page does not scroll sideways').toBeLessThanOrEqual(widths.client);
          }));

        it(`${look.name} ${variant.name} ${scheme}: a refused start keeps its sentence, the words and the file; the second press is the same request`, () =>
          withPage(variant, scheme, `&refuse=1${look.query(scheme)}`, async tab => {
            await fill(tab);
            await tab.fill(BOX, 'Look at the notes');
            await addFile(tab, 'notes.txt', 'abc');
            await tab.waitForSelector('text=notes.txt');
            await tab.getByRole('button', { name: 'Start ferret' }).click();
            await tab.waitForSelector('text=That folder cannot hold a ferret.');
            await shot(tab, `box-refused-${look.name}`, variant, scheme);
            expect(await tab.inputValue(BOX)).toBe('Look at the notes');
            expect(await tab.locator('text=notes.txt').count(), 'the file is still there').toBeGreaterThan(0);
            await tab.getByRole('button', { name: 'Start ferret' }).click();
            await tab.waitForFunction(() => window.location.pathname !== '/d/fake/new');
            const sent = await starts(tab);
            expect(sent).toHaveLength(2);
            expect(sent[1]?.body).toMatchObject({ initialAttachments: [{ filename: 'notes.txt', base64: 'YWJj' }] });
          }));
      }
  }
});

const WORDS = 'Look at the garden photo 101 and count the red flowers in it';
const AGAIN = 'Then tell me which bed needs water first and why';

describe('New ferret: typing fast in the shared message box loses no letter', () => {
  for (const delay of [0, 30])
    it(`a key each ${delay} ms at 390: every letter is there`, () =>
      withPage(VARIANTS[1], 'light', '', async tab => {
        await tab.focus(BOX);
        await tab.keyboard.type(WORDS, { delay });
        await tab.waitForTimeout(500);
        expect(await tab.inputValue(BOX)).toBe(WORDS);
      }));

  it('select all, delete and type anew at 60 ms at 390: the new words are whole, none of the old', () =>
    withPage(VARIANTS[1], 'light', '', async tab => {
      await tab.focus(BOX);
      await tab.keyboard.type(WORDS, { delay: 0 });
      await tab.keyboard.press('Control+A');
      await tab.keyboard.press('Backspace');
      await tab.keyboard.type(AGAIN, { delay: 60 });
      await tab.waitForTimeout(500);
      console.log(`RENDERS:${JSON.stringify(await tab.evaluate(() => (window as unknown as { __r?: unknown }).__r))}`);
      const got = await tab.inputValue(BOX);
      console.log(`GOT:${JSON.stringify(got)}`);
      expect(got).toBe(AGAIN);
    }));
});
