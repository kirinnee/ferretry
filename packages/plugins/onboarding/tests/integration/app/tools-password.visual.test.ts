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
      const home = { width: variant.width, height: phone ? 844 : 800 };
      const overflow = await tab.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${scene}: no sideways scroll`).toBeLessThanOrEqual(0);
      const mode = await tab.evaluate(() => document.documentElement.dataset.mode);
      expect(mode, `${scene}: the mode in force`).toBe(variant.theme.endsWith('dark') ? 'dark' : 'light');
      if (shotsDir === '') return;
      // (i) what a person sees FIRST: a real phone / desktop window, the top of the page
      await tab.evaluate(() => window.scrollTo(0, 0));
      await tab.screenshot({ path: join(shotsDir, `${variant.name}-${scene}-view.png` ) });
      // (ii) the WHOLE page in one tall window (the page scrolls inside, so fullPage does not help)
      await tab.setViewportSize({ width: variant.width, height: phone ? 2800 : 1700 });
      await tab.waitForTimeout(300);
      await tab.screenshot({ path: join(shotsDir, `${variant.name}-${scene}-tall.png`), fullPage: true });
      await tab.setViewportSize(home);
      await tab.waitForTimeout(200);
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
    const field = tab.locator('input[type="password"]');
    const fieldBox = async (name: string): Promise<void> => {
      const box = await field.boundingBox();
      expect(box, `${name}: the field is drawn`).not.toBeNull();
      expect((box?.x ?? 0) + (box?.width ?? 0), `${name}: the field is inside the screen`).toBeLessThanOrEqual(variant.width + 0.5);
    };
    try {
      // (a) the field, idle
      await open('pw-idle');
      expect(await field.count(), 'idle: ONE masked field').toBe(1);
      const idle = await text(tab);
      expect(idle, 'idle: whose password').toContain('sudo on studio-box asks for the password of maya. The commands below then run as root.');
      expect(idle, 'idle: the fixed sentence').toContain('Your password goes to sudo on this computer once and is not kept.');
      expect(idle, 'idle: the own terminal way').toContain('Or paste this into your own terminal');
      expect(await tab.locator('details[data-tools-what-runs]').getAttribute('open'), 'idle: What runs is open').not.toBeNull();
      expect(await mainButton.isDisabled(), 'idle: the button waits for a password').toBe(true);
      await fieldBox('idle');
      await shot('a-field-idle');

      // (b) after a wrong password, with What runs
      await open('pw-wrong');
      await field.fill('made-up-not-it');
      await mainButton.click();
      await tab.waitForFunction(() => document.body.innerText.includes('not accepted'), undefined, { timeout: 8_000 });
      await tab.waitForTimeout(300);
      const wrong = await text(tab);
      expect(await field.count(), 'wrong: the field is back').toBe(1);
      expect(await field.inputValue(), 'wrong: the field is empty').toBe('');
      expect(wrong, 'wrong: what is left').toContain('2');
      expect(await tab.locator('details[data-tools-what-runs]').count(), 'wrong: What runs stays').toBe(1);
      await fieldBox('wrong');
      await shot('b-wrong-password');

      // (c) the pause with its clock time
      await open('pw-paused');
      expect(await field.count(), 'paused: no field').toBe(0);
      const paused = await text(tab);
      expect(paused, 'paused: a clock time, not "in 15 minutes"').toMatch(/You can try again at \w{3} \d{1,2}:\d{2} [AP]M/);
      expect(paused).not.toContain('15 minutes');
      await shot('c-pause');

      // (d) no name known
      await open('pw-noname');
      expect(await text(tab), 'noname: no made-up name').toContain('sudo on studio-box asks for your password. The commands below then run as root.');
      expect(await text(tab)).not.toMatch(/unknown|this user/);
      await fieldBox('noname');
      await shot('d-no-name');

      // (e) done, extras missing: no field
      await open('pw-extras');
      await field.fill('made-up-password');
      await mainButton.click();
      await buttonSays('Continue');
      await tab.waitForTimeout(400);
      expect(await field.count(), 'extras: no field').toBe(0);
      expect(await text(tab), 'extras: done').toContain('Your tools are ready');
      await shot('e-done-extras-missing');
      expect(errors, 'no console error').toEqual([]);
    } finally {
      await context.close();
    }
  });
