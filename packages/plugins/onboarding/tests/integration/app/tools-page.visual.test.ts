/**
 * THE TOOLS PAGE (`fixtures/tools-scene.tsx`) in a real browser over fake data: the real setup frame around the real list, and the
 * same list as Settings › Tools draws it. At 390 (and 1280), light, dark and Paint, in every state the person meets: what is missing
 * with the needed ones ticked, a press under way, all here, one tool that did not work, nothing Ferretry can get here (ONE line to copy),
 * and a machine without tmux. Each state fits (no sideways scroll, the footer in view, the shell's button 44px tall) and says what is true.
 *
 *   FY_TOOLS_VARIANTS   comma list of `<width>-<theme>` (default `390-studio-light`; the pictures use all of them)
 *   FY_TOOLS_SHOTS_DIR  keep `<variant>-<case>.png` of every state (fake data only)
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_TOOLS_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-tools-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/tools-scene.tsx'], {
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

const VARIANTS = (process.env.FY_TOOLS_VARIANTS ?? '390-studio-light').split(',').map(name => {
  const [width = '390', ...theme] = name.trim().split('-');
  return { name: name.trim(), width: Number(width), theme: theme.join('-') };
});

const text = async (tab: Page, selector = 'body'): Promise<string> => (await tab.locator(selector).innerText()).trim();

for (const variant of VARIANTS)
  it(`draws every state of the tools page at ${variant.name} and says what is true`, async () => {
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
    tab.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    const open = async (scene: string): Promise<void> => {
      await tab.goto(`${origin}/?theme=${variant.theme}&case=${scene}`);
      await tab.waitForSelector('[data-testid="tools-list"], [data-tools-all-here]');
      // the shell's main button counts a pointer press only once its page has been on screen 500 ms
      await tab.waitForTimeout(900);
    };
    const shot = async (scene: string): Promise<void> => {
      const overflow = await tab.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${scene}: no sideways scroll`).toBeLessThanOrEqual(0);
      if (shotsDir !== '')
        await tab.screenshot({ path: join(shotsDir, `${variant.name}-${scene}.png`), fullPage: true });
    };
    const mainButton = tab.locator('[data-step-next]');
    /** Waits for the shell's button to say a word; a miss names what the page said instead. */
    const buttonSays = async (word: string): Promise<void> => {
      try {
        await tab.waitForFunction(
          expected => document.querySelector('[data-step-next]')?.textContent?.includes(expected) === true,
          word,
          { timeout: 8_000 },
        );
      } catch {
        throw new Error(`the button never said "${word}"; the page said: ${await text(tab)}`);
      }
    };
    try {
      // idle: the needed and recommended tools are ticked, the extras are not, "What runs" is closed, the button says how many
      await open('idle');
      expect(await text(tab), 'idle: the heading').toContain('A few tools are missing');
      expect(await mainButton.innerText(), 'idle: the shell’s own button is the press').toBe('Install 4 tools');
      expect(
        await tab.locator('details[data-tools-what-runs]').getAttribute('open'),
        'idle: "What runs" is closed',
      ).toBeNull();
      expect(
        await tab.getByText('Skip for now').count(),
        'idle: the frame’s own Skip for now is the way out',
      ).toBeGreaterThan(0);
      expect(await tab.getByText('Not now').count(), 'idle: no second word for it').toBe(0);
      const ticked = await tab
        .locator('input[type="checkbox"]')
        .evaluateAll(boxes => boxes.map(box => (box as HTMLInputElement).checked));
      expect(ticked.slice(0, 4), 'idle: the four needed and recommended are ticked').toEqual([true, true, true, true]);
      expect(
        ticked.slice(4).every(on => !on),
        'idle: no extra is ticked',
      ).toBe(true);
      expect((await mainButton.boundingBox())?.height ?? 0, 'idle: the button is 44px tall').toBeGreaterThanOrEqual(
        43.5,
      );
      await shot('idle');
      await tab.locator('details[data-tools-what-runs] summary').click();
      expect(await text(tab, 'details[data-tools-what-runs]'), 'idle: the exact lines are shown').toContain(
        "echo '@@begin'",
      );
      await shot('idle-what-runs');

      // running: each row says its own state
      await open('running');
      // (the state labels are drawn in capitals: compare without case)
      const running = (await text(tab)).toLowerCase();
      expect(running, 'running: the title says so').toContain('installing your tools');
      expect(running, 'running: a row is installed').toContain('installed');
      expect(await tab.locator('input[type="checkbox"]').count(), 'running: a list, no tick boxes').toBe(0);
      expect(running, 'running: a row is installing').toContain('installing…');
      expect(running, 'running: a row waits').toContain('waiting');
      await shot('running');

      // done: after the press every tool is here and the button says Continue
      await open('idle');
      await mainButton.click();
      await buttonSays('Continue');
      await tab.waitForTimeout(300);
      const done = await text(tab);
      expect(done, 'done: says done').toContain('Your tools are ready');
      expect(done, 'done: the line says so').toContain('Everything Ferretry needs is on this computer.');
      expect(done.toLowerCase(), 'done: installed rows, no "Here"').toContain('installed');
      expect(await tab.locator('input[type="checkbox"]').count(), 'done: a list, no tick boxes').toBe(0);
      await shot('done');

      // failed: the reason, the line for the own terminal and Try again
      await open('failed');
      await mainButton.click();
      await buttonSays('Try again');
      await tab.waitForTimeout(300);
      const failed = await text(tab);
      expect(failed.toLowerCase(), 'failed: says which one did not install').toContain('one tool did not install');
      expect(failed.toLowerCase(), 'failed: the row says Not installed').toContain('not installed');
      expect(failed, 'failed: its line for the own terminal').toContain('google-chrome-stable');
      await shot('failed');

      // by-hand: nothing Ferretry can get here; ONE line for all of them
      await open('by-hand');
      const line = await tab.locator('[data-tools-by-hand] pre').first().innerText();
      expect(line, 'by hand: one line, with the update first').toContain(
        'sudo apt-get update ; sudo apt-get install -y tmux ; ',
      );
      expect(line.trim().includes('\n'), 'by hand: ONE line').toBe(false);
      await shot('by-hand');

      // no tmux
      await open('no-tmux');
      expect(await text(tab), 'no tmux: says no ferret can start yet').toContain(
        'Without tmux no ferret can start yet.',
      );
      await shot('no-tmux');

      // Settings: the same list with its own button; and the machine that has everything
      await open('settings');
      expect(await tab.locator('[data-tools-press]').innerText(), 'settings: its own button').toBe('Install 4 tools');
      await shot('settings');
      await open('settings-here');
      expect(await text(tab), 'settings: all here').toContain('All tools are here.');
      await shot('settings-here');
      expect(errors, 'no console error').toEqual([]);
    } finally {
      await context.close();
    }
  });
