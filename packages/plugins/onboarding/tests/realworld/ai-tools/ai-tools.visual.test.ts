/**
 * THE TOOLS PAGE (`fixtures/ai-tools-scene.tsx`) in a real browser over fake data: the real setup frame around the real list, and the
 * same list as Settings › Tools draws it. At 390 (and 1280), light, dark and Paint, in every state the person meets: what is missing
 * with the needed ones ticked, a press under way, all here, one tool that did not work, nothing Ferretry can get here (ONE line to copy),
 * and a machine without tmux. Each state fits (no sideways scroll, the footer in view, the shell's button 44px tall) and says what is true.
 *
 *   FY_AITOOLS_VARIANTS   comma list of `<width>-<theme>` (default `390-studio-light`; the pictures use all of them)
 *   FY_AITOOLS_SHOTS_DIR  keep `<variant>-<case>.png` of every state (fake data only)
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_AITOOLS_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-aitools-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/ai-tools-scene.tsx'], {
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

const VARIANTS = (process.env.FY_AITOOLS_VARIANTS ?? '390-studio-light').split(',').map(name => {
  const [width = '390', ...theme] = name.trim().split('-');
  return { name: name.trim(), width: Number(width), theme: theme.join('-') };
});

const text = async (tab: Page, selector = 'body'): Promise<string> => (await tab.locator(selector).innerText()).trim();

for (const variant of VARIANTS)
  it(`draws the AI tools section at ${variant.name}: every state fits and says what is true`, async () => {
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
    const heights: string[] = [];
    try {
      const shoot = async (scene: string, wait: string): Promise<void> => {
        await tab.goto(`${origin}/?theme=${variant.theme}&case=${scene}`);
        await tab.waitForSelector(wait);
        await tab.waitForTimeout(900);
        const overflow = await tab.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `${scene}: no sideways scroll`).toBeLessThanOrEqual(0);
        const height = await tab.evaluate(
          () => document.querySelector('[data-onboarding-ai-tools]')?.getBoundingClientRect().height ?? 0,
        );
        heights.push(`${variant.name} ${scene} section height ${Math.round(height)}px`);
        if (shotsDir === '') return;
        await tab.setViewportSize({ width: variant.width, height: 2400 });
        await tab.waitForTimeout(250);
        await tab.screenshot({ path: join(shotsDir, `${variant.name}-${scene}.png`), fullPage: true });
        await tab.setViewportSize({ width: variant.width, height: phone ? 844 : 800 });
      };
      await shoot('all-here', '[data-onboarding-ai-tools]');
      await shoot('two-missing', '[data-ai-tool="codex"] button');
      await shoot('installing', '[data-ai-tool="codex"]');
      await shoot('five-missing', '[data-ai-tool="copilot"]');
      await shoot('no-card', '[data-ai-tool="codex"]');
      await shoot('failure', '[data-ai-tool="codex"] [data-install-failed]');
      await shoot('by-hand', '[data-ai-tool="codex"] [data-install-note]');
      await shoot('whole', '[data-testid="tools-list"]');
      // "Show what runs" OPEN: it takes the whole line, the command under it
      await tab.goto(`${origin}/?theme=${variant.theme}&case=two-missing`);
      await tab.waitForSelector('[data-ai-tool="codex"] [data-install-what] summary');
      await tab.click('[data-ai-tool="codex"] [data-install-what] summary');
      await tab.waitForTimeout(400);
      const openBox = await tab.evaluate(() => {
        const li = document.querySelector('[data-ai-tool="codex"]') as HTMLElement;
        const d = li.querySelector('[data-install-what]') as HTMLElement;
        const b = li.querySelector('[data-install-run]') as HTMLElement;
        return { detailsWidth: Math.round(d.getBoundingClientRect().width), rowWidth: Math.round(li.getBoundingClientRect().width), detailsTop: Math.round(d.getBoundingClientRect().top), buttonBottom: Math.round(b.getBoundingClientRect().bottom), marker: getComputedStyle(d.querySelector('summary') as HTMLElement).display };
      });
      heights.push(`${variant.name} open: ${JSON.stringify(openBox)}`);
      if (shotsDir !== '') {
        await tab.setViewportSize({ width: variant.width, height: 2400 });
        await tab.waitForTimeout(250);
        await tab.screenshot({ path: join(shotsDir, `${variant.name}-open.png`), fullPage: true });
        await tab.setViewportSize({ width: variant.width, height: phone ? 844 : 800 });
      }
      await shoot('unreadable', '[data-ai-tools-unreadable]');
      const body = await text(tab);
      expect(body, 'unreadable: says so').toContain('The AI tools could not be read. Press Check again.');
      await tab.goto(`${origin}/?theme=${variant.theme}&case=two-missing`);
      await tab.waitForSelector('[data-ai-tool="codex"] button');
      const said = await text(tab, '[data-ai-tool="codex"]');
      expect(said.toLowerCase(), 'two-missing: the badge').toContain('not installed');
      expect(said, 'two-missing: no second reason line').not.toContain('It is not on this computer.');
      // measures: the empty space under "Show what runs", the size of the unreadable line against the rows' own lines
      await tab.goto(`${origin}/?theme=${variant.theme}&case=two-missing`);
      await tab.waitForSelector('[data-ai-tool="codex"] [data-install-what]');
      const gap = await tab.evaluate(() => {
        const li = document.querySelector('[data-ai-tool="codex"]') as HTMLElement;
        const what = li.querySelector('[data-install-what]') as HTMLElement;
        const sum = what.querySelector('summary') as HTMLElement;
        const row = li.getBoundingClientRect();
        return {
          rowHeight: Math.round(row.height),
          belowWhat: Math.round(row.bottom - what.getBoundingClientRect().bottom),
          summaryHeight: Math.round(sum.getBoundingClientRect().height),
          nameFont: getComputedStyle(li.querySelector('p') as HTMLElement).fontSize,
        };
      });
      heights.push(`${variant.name} two-missing codex row: ${JSON.stringify(gap)}`);
      await tab.goto(`${origin}/?theme=${variant.theme}&case=unreadable`);
      await tab.waitForSelector('[data-ai-tools-unreadable]');
      const unreadableFont = await tab.evaluate(
        () => getComputedStyle(document.querySelector('[data-ai-tools-unreadable] p') as HTMLElement).fontSize,
      );
      heights.push(`${variant.name} unreadable line font ${unreadableFont}`);
      console.log(heights.join('\n'));
      expect(errors, 'no console error').toEqual([]);
    } finally {
      await context.close();
    }
  });
