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

/** The deep path of eight long folders (the scene reads any path: an unknown folder is empty). */
const DEEP =
  '/home/sam/work/international-client-programmes/northern-region-timetable-service/quarterly-planning-archive/scheduling-engine-rewrite/passenger-information-displays/accessibility-review-2026/final-reports';

/** The folder bar on a long path: ONE line, no two crumbs drawn over each other, the bar and the New folder button one height. */
const barIsClean = async (tab: Page, label: string): Promise<void> => {
  const m = await tab.evaluate(() => {
    const visible = (node: Element) => {
      const own = node.getBoundingClientRect();
      const li = (node.closest('li') ?? node).getBoundingClientRect();
      return { left: Math.max(own.left, li.left), right: Math.min(own.right, li.right) };
    };
    const crumbs = [...document.querySelectorAll('[data-explorer-crumb]')].map(visible);
    let overlap = 0;
    for (let i = 0; i < crumbs.length; i += 1)
      for (let j = i + 1; j < crumbs.length; j += 1) {
        const a = crumbs[i] as { left: number; right: number };
        const b = crumbs[j] as { left: number; right: number };
        overlap = Math.max(overlap, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      }
    const narrowest = Math.min(...crumbs.map(c => c.right - c.left));
    const bar = document.querySelector('[data-explorer-bar-mode]')?.getBoundingClientRect();
    const make = [...document.querySelectorAll('button')]
      .find(b => (b.textContent ?? '').trim() === 'New folder')
      ?.getBoundingClientRect();
    const tops = new Set(
      [...document.querySelectorAll('[data-explorer-crumb]')].map(n => {
        const r = n.getBoundingClientRect();
        return Math.round((r.top + r.height / 2) / 20);
      }),
    );
    return {
      overlap,
      narrowest,
      barH: Math.round(bar?.height ?? 0),
      makeH: Math.round(make?.height ?? 0),
      lines: tops.size,
      count: crumbs.length,
    };
  });
  expect(m.count, label + ': crumbs are drawn').toBeGreaterThanOrEqual(1);
  expect(m.narrowest, label + ': every shown name is at least 48 px wide').toBeGreaterThanOrEqual(48);
  expect(m.overlap, label + ': no two crumbs overlap').toBeLessThanOrEqual(0.5);
  expect(m.lines, label + ': one line').toBe(1);
  expect(m.makeH, label + ': New folder is as high as the bar').toBe(m.barH);
};

describe('create a project', () => {
  it('goes through every step on a phone, with no console error and no sideways scroll', async () => {
    const context = await browser.newContext({
      viewport: { width: PHONE.width, height: PHONE.height },
      colorScheme: 'light',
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
      await tab.goto(`${origin}/?theme=studio-light&${query}`);
      await tab.waitForSelector('[data-scene-ready] > *', { timeout: 15_000 });
    };
    try {
      // The whole flow, a stepper: pick, name, repos, GitHub, defaults, done. A sheet on a desktop, a page on a phone.
      await open('stage=flow&view=list');
      await noSideways(tab);
      await tab.waitForSelector('[data-explorer-state="ready"]');
      expect(await tab.locator('[data-create-sheet]').getAttribute('data-create-sheet')).toBe('page');
      // The Close pill and the progress row have air between them (the pill's bottom is above the row's top).
      const gap = await tab.evaluate(() => {
        const close = document.querySelector('[data-create-close]')?.getBoundingClientRect();
        const row = document.querySelector('[data-step-progress]')?.getBoundingClientRect();
        return close === undefined || row === undefined ? -1 : row.top - close.bottom;
      });
      expect(gap, 'Close does not touch the progress row').toBeGreaterThanOrEqual(4);
      await tab.locator('[data-explorer-entry="work"]').click();
      await tab.waitForSelector('[data-explorer-crumb="/home/sam/work"]');
      await pageSettled(tab);
      await tab.getByRole('button', { name: 'Next' }).click();
      await tab.waitForSelector('[data-create-step="name"]');
      await pageSettled(tab);
      await tab.getByRole('button', { name: 'Create project' }).click();
      await tab.waitForSelector('[data-repos="ready"]');
      await pageSettled(tab);
      await tab.getByRole('button', { name: 'Next' }).click();
      await tab.waitForSelector('[data-create-step="github"]');
      // The person picks the account by hand: two connected accounts, none chosen for them.
      await tab.waitForSelector('[data-github-accounts]');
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
      // The third row (the machine's default is the second): taken by place, its name read off the row.
      const chosen = ((await tab.locator('[role="option"]').nth(2).innerText()).split('\n')[0] ?? '').trim();
      expect(chosen, 'the choice has a name').not.toBe('');
      await tab.locator('[role="option"]').nth(2).click();
      await tab.getByRole('button', { name: 'Adopt 2 worktrees' }).click();
      await tab.waitForSelector('[data-stray="done"]');
      await pageSettled(tab);
      await tab.getByRole('button', { name: 'Next' }).click();
      await tab.waitForSelector('[data-create-step="done"]');
      expect(await tab.innerText('[data-done-runtime]')).toContain(chosen);
      // The page says the name the person picked by, never the stored one.
      expect(await tab.innerText('[data-done-runtime]')).not.toContain('claude-zai-glm');
      expect(await tab.innerText('[data-done-worktrees]')).toContain('2 adopted');

      // The folder bar with eight long folders, at 390 and at 344: one line, nothing drawn over anything.
      await open(`stage=explorer&view=list&at=${DEEP}`);
      await tab.waitForSelector('[data-explorer-state="ready"]');
      await noSideways(tab);
      await barIsClean(tab, '390');
      await tab.setViewportSize({ width: 344, height: PHONE.height });
      await tab.evaluate(() => new Promise(done => requestAnimationFrame(() => done(null))));
      await noSideways(tab);
      await barIsClean(tab, '344');

      expect(errors, 'no console error').toEqual([]);
    } finally {
      await context.close();
    }
  });
});
