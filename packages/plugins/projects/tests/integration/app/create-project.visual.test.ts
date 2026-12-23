/**
 * "CREATE A PROJECT" on a phone (390, light), over fake data: the whole flow, a stepper (pick a folder, name, repos, GitHub,
 * defaults, done), with no console error and no sideways scroll. One test: the look, the other widths and the gallery of
 * single stages were deleted (visual-cut-1).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { hiddenFocusStops, sceneBuilder, sharedChromium, pageSettled } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-create-project-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/create-project-scene.tsx'],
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

const PHONE = { width: 390, height: 844 } as const;

// PROBE (not for a PR): a webp of every stage, FY_FIRSTRUN_SHOTS=<dir>, Paint, light then dark.
let shotNo = 0;
const shot = async (tab: Page, mode: string, name: string): Promise<void> => {
  const dir = process.env.FY_FIRSTRUN_SHOTS ?? '';
  if (dir === '') return;
  const { mkdir, writeFile } = await import('node:fs/promises');
  await mkdir(dir, { recursive: true });
  shotNo += 1;
  const png = (await tab.screenshot({ type: 'png' })).toString('base64');
  const probe = await tab.context().newPage();
  try {
    const webp = await probe.evaluate(async source => {
      const image = new Image();
      image.src = `data:image/png;base64,${source}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext('2d')?.drawImage(image, 0, 0);
      const blob: Blob = await new Promise(done => canvas.toBlob(b => done(b as Blob), 'image/webp', 0.82));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let text = '';
      for (const byte of bytes) text += String.fromCharCode(byte);
      return btoa(text);
    }, png);
    await writeFile(
      `${dir}/cp-390-${mode}-${String(shotNo).padStart(2, '0')}-${name}.webp`,
      Buffer.from(webp, 'base64'),
    );
  } finally {
    await probe.close();
  }
};

const noSideways = async (tab: Page): Promise<void> => {
  const overflow = await tab.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, 'the screen does not scroll sideways').toBeLessThanOrEqual(0);
  // Content clipped by an ancestor does not scroll the page, so look at where every element ends too.
  const stray = await tab.evaluate(() => {
    const limit = document.documentElement.clientWidth + 1;
    return [...document.querySelectorAll('[data-scene-ready] *')]
      .filter(node => node.getBoundingClientRect().right > limit)
      .map(node => `${node.tagName.toLowerCase()}.${String(node.className).slice(0, 40)}`)
      .slice(0, 3);
  });
  expect(stray, 'nothing is drawn past the right edge').toEqual([]);
};

describe('create a project', () => {
  for (const mode of process.env.FY_FIRSTRUN_SHOTS ? ['light', 'dark'] : ['light'])
    it(`goes through every step on a phone, with no console error and no sideways scroll (${mode})`, async () => {
      const context = await browser.newContext({
        viewport: { width: PHONE.width, height: PHONE.height },
        colorScheme: mode === 'dark' ? 'dark' : 'light',
        deviceScaleFactor: 2,
        hasTouch: true,
        isMobile: true,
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
      const open = async (query: string): Promise<void> => {
        await tab.goto(
          process.env.FY_FIRSTRUN_SHOTS
            ? `${origin}/?theme=watercolour-${mode}&look=paint&${query}`
            : `${origin}/?theme=studio-light&${query}`,
        );
        await tab.waitForSelector('[data-scene-ready] > *', { timeout: 15_000 });
      };
      try {
        // The whole flow, a stepper: pick, name, repos, GitHub, defaults, done. A sheet on a desktop, a page on a phone.
        await open('stage=flow&view=list');
        await noSideways(tab);
        await tab.waitForSelector('[data-explorer-state="ready"]');
        await shot(tab, mode, 'pick-folder');
        expect(await tab.locator('[data-create-sheet]').getAttribute('data-create-sheet')).toBe('page');
        await tab.locator('[data-explorer-entry="work"]').click();
        await tab.waitForSelector('[data-explorer-crumb="/home/sam/work"]');
        await pageSettled(tab);
        await tab.getByRole('button', { name: 'Next' }).click();
        await tab.waitForSelector('[data-create-step="name"]');
        await shot(tab, mode, 'name');
        await pageSettled(tab);
        await tab.getByRole('button', { name: 'Create project' }).click();
        await tab.waitForSelector('[data-repos="ready"]');
        await shot(tab, mode, 'repos');
        await pageSettled(tab);
        await tab.getByRole('button', { name: 'Next' }).click();
        await tab.waitForSelector('[data-create-step="github"]');
        // The person picks the account by hand: two connected accounts, none chosen for them.
        await tab.waitForSelector('[data-github-accounts]');
        await shot(tab, mode, 'github');
        expect(await tab.locator('[data-choice]').count()).toBe(2);
        await tab.locator('[data-choice="github-202"]').click();
        await pageSettled(tab);
        await tab.getByRole('button', { name: 'Use this account' }).click();
        await tab.waitForSelector('[data-github-linked]');
        expect(await tab.innerText('[data-github-saved]')).toContain('Ferrets here push as @sam-at-work.');
        await pageSettled(tab);
        await tab.getByRole('button', { name: 'Next' }).click();
        await tab.waitForSelector('[data-create-step="defaults"]');
        await tab.waitForSelector('[data-defaults-adopt]');
        await tab.waitForSelector('[data-defaults-permission]');
        await shot(tab, mode, 'defaults');
        expect(await tab.innerText('[data-defaults-root]')).toContain(
          '/home/sam/.ferretry-worktrees/11111111-1111-4111-8111-111111111111/',
        );
        expect(await tab.locator('[data-stray]').count()).toBe(3);
        // Tabbing through Defaults never lands a control fully under the stuck footer (the dialog's body keeps room for it).
        expect(await hiddenFocusStops(tab), 'no focused control is hidden under the footer').toEqual([]);
        // The runtime dropdown: the machine's default first, what cannot start greyed with the daemon's reason.
        await tab.locator('[data-defaults-runtime] button').first().click();
        await tab.waitForSelector('[role="option"]');
        expect(await tab.locator('[role="option"]').count()).toBe(5);
        expect(await tab.innerText('[role="listbox"]')).toContain('Not installed');
        await tab.locator('[role="option"]', { hasText: 'claude-zai-glm' }).first().click();
        await tab.getByRole('button', { name: 'Adopt 2 worktrees' }).click();
        await tab.waitForSelector('[data-stray="done"]');
        await pageSettled(tab);
        await tab.getByRole('button', { name: 'Next' }).click();
        await tab.waitForSelector('[data-create-step="done"]');
        await shot(tab, mode, 'done');
        expect(await tab.innerText('[data-done-runtime]')).toContain('claude-zai-glm');
        expect(await tab.innerText('[data-done-worktrees]')).toContain('2 adopted');

        await noSideways(tab);
        expect(errors, 'no console error').toEqual([]);
      } finally {
        await context.close();
      }
    });
});
