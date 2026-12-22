/**
 * THE MACHINE-SETUP COPY REVIEW, in a real browser over fixed fake data (`fixtures/setup-steps-scene.tsx`), on a phone: the review
 * shows every command and script in full before it is trusted, with its tick, stays inside the screen, keeps every control a 44px
 * target and logs no error. (The rest of the old matrix is deleted.)
 */
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

// The browser's types come from the helper that launches it, so this package declares no browser library of its own.
type Browser = Awaited<ReturnType<typeof sharedChromium>>;
type BrowserContext = Awaited<ReturnType<Browser['newContext']>>;
type Page = Awaited<ReturnType<BrowserContext['newPage']>>;

const packageRoot = import.meta.dir;

const PHONE = { name: '390', width: 390, height: 844, phone: true } as const;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-setup-steps-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/setup-steps-scene.tsx'],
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
  if (code !== 0) throw new Error(`the setup-steps scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  const { css, js } = await build();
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
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const newContext = async (viewport: typeof PHONE, mode: 'light' | 'dark'): Promise<BrowserContext> => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: mode,
    deviceScaleFactor: viewport.phone ? 2 : 1,
    ...(viewport.phone ? { isMobile: true, hasTouch: true } : {}),
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  return context;
};

const open = async (context: BrowserContext, view: string, mode: 'light' | 'dark'): Promise<Page> => {
  const tab = await context.newPage();
  await tab.goto(`${server?.url.origin ?? ''}/?view=${view}&theme=studio-${mode}`);
  return tab;
};

/** Picks the one paired machine and reads its review, as a person does. */
const toCopyReview = async (tab: Page): Promise<void> => {
  await tab.locator('[data-copy-source] label:has(input[type="radio"])').first().click();
  await tab.locator('[data-copy-read]').click();
  await tab.waitForSelector('[data-copy-review]');
};

/** On a phone, every control a person presses in the copy flow is a 44px target (the label around a tick or a radio counts). */
const tapTargetsAreBigEnough = async (tab: Page): Promise<void> => {
  const targets = tab.locator(
    '[data-copy-review] label:has(input), [data-copy-review] button, [data-copy-review] [role="combobox"]',
  );
  for (let at = 0; at < (await targets.count()); at += 1) {
    const height = (await targets.nth(at).boundingBox())?.height ?? 0;
    const which = (await targets.nth(at).evaluate(element => element.outerHTML)).slice(0, 160);
    expect(height, `a tap target is under 44px tall: ${which}`).toBeGreaterThanOrEqual(43);
  }
};

const insideScreen = async (tab: Page, selector: string, width: number): Promise<void> => {
  const boxes = tab.locator(selector);
  for (let at = 0; at < (await boxes.count()); at += 1) {
    const box = await boxes.nth(at).boundingBox();
    // An element that draws nothing (an <option> inside a closed menu) has no box to be outside the screen.
    if (box === null) continue;
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width + 1);
  }
};

it('Copy review: every command and script in full, with its tick (390, light)', async () => {
  const context = await newContext(PHONE, 'light');
  const tab = await open(context, 'copy-first', 'light');
  const errors: string[] = [];
  tab.on('pageerror', error => errors.push(error.message));
  tab.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  try {
    await toCopyReview(tab);
    const text = await tab.locator('[data-copy-review]').innerText();
    expect(text).toContain('bash ./guard.sh');
    expect(text).toContain('echo "guard ran for $1"');
    expect(text).toContain('node ./notes-server.js --port 4100');
    expect(text).toContain('AWS_PROFILE');
    expect(await tab.locator('[data-copy-runnable] input[type="checkbox"]').count()).toBe(2);
    // The remedy's `secret set` is drawn as code, not as raw backticks.
    const key = tab.locator('[data-copy-key="NOTES_KEY"]');
    expect(await key.locator('code').count()).toBe(1);
    expect(await key.innerText()).not.toContain('`');
    expect(await tab.locator('[data-copy-item-tick="profile/dev"]').count()).toBe(1);
    await insideScreen(tab, '[data-copy-review] *', PHONE.width);
    await tapTargetsAreBigEnough(tab);
    const overflow = await tab.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
    expect(errors, 'no console error').toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
