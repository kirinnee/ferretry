/**
 * F6061 U7's "Go to file" in the command bar, in a real browser (desktop, light), over FAKE data: the REAL `CommandBar` with
 * Projects' own source on a project page. Enter on `src/entry-ts` goes to THAT file in the project's own Files tab, whatever ferret works in the
 * project (`/d/<daemon>/projects/<id>?tab=files&file=src%2Fentry-ts`), with no console error. One test: the other widths, the option ids,
 * the refused searches and the no-ferret page were deleted (visual-cut-1).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-bar-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/bar-scene.tsx'], {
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
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const DESKTOP = { width: 1_280, height: 900 } as const;

/** The options on screen: id, text, and whether the bar marks it selected. */
const options = (tab: Page) =>
  tab.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(node => ({
      id: node.id,
      text: node.innerText.replaceAll(/\s+/gu, ' ').trim(),
      selected: node.getAttribute('aria-selected') === 'true',
    })),
  );

const active = (tab: Page) => tab.locator('#fy-command-bar-input').getAttribute('aria-activedescendant');

const typeEntry = async (tab: Page): Promise<void> => {
  await tab.locator('#fy-command-bar-input').fill('entry');
  await tab.waitForFunction(() => document.querySelectorAll('[role="option"]').length >= 5, undefined, {
    timeout: 8_000,
  });
};

describe('Go to file in the command bar', () => {
  it('Enter on src/entry-ts opens THAT file in the file view of the ferret working here (desktop)', async () => {
    const context = await browser.newContext({ viewport: DESKTOP, colorScheme: 'light' });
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
    try {
      await tab.goto(`${origin}/?theme=studio-light&view=ready`);
      await tab.waitForSelector('#fy-command-bar-input', { timeout: 15_000 });
      await typeEntry(tab);
      for (
        let press = 0;
        press < 12 && !(await options(tab)).some(o => o.selected && o.text.startsWith('entry-ts'));
        press += 1
      )
        await tab.keyboard.press('ArrowDown');
      const chosen = (await options(tab)).find(option => option.selected);
      expect(chosen?.text.startsWith('entry-ts'), 'the highlighted row is entry-ts').toBe(true);
      expect(await active(tab), 'and aria-activedescendant names it, not entry.ts').toBe(chosen?.id ?? null);
      await tab.keyboard.press('Enter');
      await tab.waitForFunction(() => document.body.hasAttribute('data-went'), undefined, { timeout: 8_000 });
      expect(await tab.evaluate(() => document.body.getAttribute('data-went'))).toBe(
        '/d/fake/projects/00000000-0000-4000-8000-000000000001?tab=files&file=src%2Fentry-ts',
      );
      expect(errors, 'no console error').toEqual([]);
    } finally {
      await context.close();
    }
  });
});
