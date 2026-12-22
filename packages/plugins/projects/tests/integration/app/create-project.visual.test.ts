/**
 * "CREATE A PROJECT" in a real browser, on a phone and a desktop, in light and dark, over fake data: the explorer as
 * cards and as a list, a deep path, a new folder, the accounts step with two accounts, the project-key sentence, the done step, a
 * link to a removed account, and the old typed-path form it replaces. Set `FY_CREATE_PROJECT_SHOTS_DIR` to keep
 * `<viewport>-<scheme>-<shot>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_CREATE_PROJECT_SHOTS_DIR ?? '';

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
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

/** The sampled cells: one phone-light and one desktop-dark by default, all four under FY_VISUAL_GRID=full. */
const CELLS = cells(
  VIEWPORTS.flatMap(viewport =>
    (['light', 'dark'] as const).map(scheme => ({ viewport, scheme, width: viewport.width })),
  ),
);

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
  for (const { viewport, scheme } of CELLS)
    it(`draws every step over fake data, with no sideways scroll (${viewport.name}, ${scheme})`, async () => {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        colorScheme: scheme,
        deviceScaleFactor: viewport.phone ? 2 : 1,
        hasTouch: viewport.phone,
        isMobile: viewport.phone,
      });
      const origin = server?.url.origin ?? '';
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const tab = await context.newPage();
      const shot = async (name: string): Promise<void> => {
        await noSideways(tab);
        if (shotsDir !== '')
          await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-${name}.png`), fullPage: true });
      };
      const open = async (query: string): Promise<void> => {
        await tab.goto(`${origin}/?theme=studio-${scheme}&${query}`);
        await tab.waitForSelector('[data-scene-ready] > *', { timeout: 15_000 });
      };
      try {
        // Before: the typed path this replaces.
        await open('stage=before');
        await shot('before-typed-path');

        // The explorer, as cards and as a list, at the home folder.
        await open('stage=explorer&view=card');
        await tab.waitForSelector('[data-explorer-state="ready"]');
        expect(await tab.innerText('body')).toContain('Documents');
        await shot('explorer-cards');
        await open('stage=explorer&view=list');
        await tab.waitForSelector('[data-explorer-state="ready"]');
        await shot('explorer-list');

        // Deep: breadcrumbs and git badges.
        await open('stage=explorer&view=list&at=/home/sam/work/clients/acme');
        await tab.waitForSelector('[data-explorer-crumb="/home/sam/work/clients"]');
        expect(await tab.locator('[data-explorer-git-badge]').count()).toBe(2);
        await shot('explorer-deep');

        // New folder, inline.
        await tab.getByRole('button', { name: 'New folder' }).click();
        await tab.locator('[data-explorer-new-folder] input').fill('.hidden');
        await shot('explorer-new-folder');

        // The projects page: the empty state's two big cards, and the plain lists.
        await open('stage=hub-empty');
        await tab.waitForSelector('[data-choice="folder"]');
        expect(await tab.locator('h1').count()).toBe(1);
        await shot('hub-empty');
        await open('stage=hub-list');
        await tab.waitForSelector('[data-registered-project]');
        await shot('hub-list');

        // The up-and-down finder: at the home it says why there is no Up; below it Up and the crumbs lead back.
        await open('stage=explorer&view=list');
        await tab.waitForSelector('[data-explorer-fence]');
        await shot('explorer-home-fence');
        await open('stage=explorer&view=list&at=/home/sam/work/clients');
        await tab.waitForSelector('[data-explorer-up]');
        await shot('explorer-up-button');

        // The whole flow, a stepper: pick, name, repos, GitHub, defaults, done. A sheet on a desktop, a page on a phone.
        await open('stage=flow&view=list');
        await tab.waitForSelector('[data-explorer-state="ready"]');
        expect(await tab.locator('[data-create-sheet]').getAttribute('data-create-sheet')).toBe(
          viewport.phone ? 'page' : 'sheet',
        );
        await settled(tab);
        await shot('flow-folder-step');
        await tab.locator('[data-explorer-entry="work"]').click();
        await tab.waitForSelector('[data-explorer-crumb="/home/sam/work"]');
        await settled(tab);
        await shot('flow-folder-chosen');
        await tab.getByRole('button', { name: 'Next' }).click();
        await tab.waitForSelector('[data-create-step="name"]');
        await shot('flow-name');
        await tab.getByRole('button', { name: 'Create project' }).click();
        await tab.waitForSelector('[data-repos="ready"]');
        await shot('flow-repos');
        await tab.getByRole('button', { name: 'Next' }).click();
        await tab.waitForSelector('[data-create-step="github"]');
        // The person picks the account by hand: two connected accounts, none chosen for them.
        await tab.waitForSelector('[data-github-accounts]');
        await settled(tab);
        expect(await tab.locator('[data-choice]').count()).toBe(2);
        await shot('flow-github');
        await tab.locator('[data-choice="github-202"]').click();
        await tab.getByRole('button', { name: 'Use this account' }).click();
        await tab.waitForSelector('[data-github-linked]');
        expect(await tab.innerText('[data-github-saved]')).toContain('Ferrets here push as @sam-at-work.');
        await shot('flow-github-linked');
        await tab.getByRole('button', { name: 'Next' }).click();
        await tab.waitForSelector('[data-create-step="defaults"]');
        await tab.waitForSelector('[data-defaults-adopt]');
        await tab.waitForSelector('[data-defaults-permission]');
        expect(await tab.innerText('[data-defaults-root]')).toContain(
          '/home/sam/.ferretry-worktrees/11111111-1111-4111-8111-111111111111/',
        );
        expect(await tab.locator('[data-stray]').count()).toBe(3);
        await settled(tab);
        await shot('flow-defaults');
        // The runtime dropdown: the machine's default first, what cannot start greyed with the daemon's reason.
        await tab.locator('[data-defaults-runtime] button').first().click();
        await tab.waitForSelector('[role="option"]');
        expect(await tab.locator('[role="option"]').count()).toBe(5);
        expect(await tab.innerText('[role="listbox"]')).toContain('Not installed');
        await shot('flow-defaults-dropdown');
        await tab.locator('[role="option"]', { hasText: 'claude-zai-glm' }).first().click();
        await tab.getByRole('button', { name: 'Adopt 2 worktrees' }).click();
        await tab.waitForSelector('[data-stray="done"]');
        await settled(tab);
        await shot('flow-defaults-adopted');
        await tab.getByRole('button', { name: 'Next' }).click();
        await tab.waitForSelector('[data-create-step="done"]');
        expect(await tab.innerText('[data-done-runtime]')).toContain('claude-zai-glm');
        expect(await tab.innerText('[data-done-worktrees]')).toContain('2 adopted');
        await shot('flow-done');

        // Clone: the same first page with the address field.
        await open('stage=flow&view=list&source=clone');
        await tab.waitForSelector('[data-explorer-state="ready"]');
        await shot('flow-folder-clone');

        // The Repos step on a project that already exists: rows that wrap, the cut sentence, an older project inside.
        await open('stage=repos');
        await tab.waitForSelector('[data-repos="ready"]');
        expect(await tab.locator('[data-repo-row]').count()).toBe(4);
        expect(await tab.innerText('[data-repos-summary]')).toBe('4 repos, 8 checkouts.');
        await shot('repos-ready');
        // The scan still running: after the 300 ms blank, the held loader says what it is doing.
        await open('stage=repos-scanning');
        await tab.waitForSelector('[data-step-wait]');
        // The held loader shows after its 300 ms blank: wait for its words, not for a time.
        await tab.waitForFunction(
          () => document.querySelector('[data-step-wait]')?.textContent?.includes('Looking for repos') === true,
        );
        expect(await tab.innerText('[data-step-wait]')).toContain('Looking for repos');
        expect(await tab.innerText('[data-step-wait]')).toContain('312 folders checked · 3 repos found');
        await shot('repos-scanning');
        // A clone running: git's phase and percent, never a made-up number.
        await open('stage=clone-progress');
        await tab.waitForSelector('[data-create-clone="receiving"]');
        expect(await tab.innerText('[data-create-clone]')).toContain('Receiving objects 45%');
        await shot('clone-progress');

        // An account picked, then linked (the project gets its own key, and the SAML line says so); no account connected; and a project with no GitHub repos.
        await open('stage=github-pick');
        await tab.waitForSelector('[data-github-accounts]');
        await tab.locator('[data-choice="github-101"]').click();
        await shot('github-picked');
        await tab.getByRole('button', { name: 'Use this account' }).click();
        // The sentence shows only once the key status says ready (the world answers ready at once).
        await tab.waitForSelector('[data-github-key-sentence]');
        expect(await tab.locator('[data-github-key-status]').count()).toBe(0);
        await shot('github-key-sentence');
        await open('stage=github-empty');
        await tab.waitForSelector('[data-github-connect]');
        expect(await tab.locator('[data-fake-connect-card]').count()).toBe(1);
        await shot('github-empty');
        await open('stage=github-none');
        await tab.waitForSelector('[data-github="none"]');
        await shot('github-none');
        // The Defaults step waiting: after the 300 ms blank, the held loader says what it is reading.
        const defaultsOf = async (stage: string): Promise<void> => {
          await open(`stage=${stage}`);
          await tab.waitForSelector('[data-repos="ready"]');
          await tab.getByRole('button', { name: 'Next' }).click();
          await tab.waitForSelector('[data-create-step="github"]');
          await tab.getByRole('button', { name: 'Skip for now' }).click();
          await tab.waitForSelector('[data-create-step="defaults"]');
        };
        await defaultsOf('defaults-reading');
        await tab.waitForFunction(
          () =>
            document
              .querySelector('[data-defaults-runtime]')
              ?.textContent?.includes('Reading this machine’s runtimes') === true,
        );
        expect(await tab.innerText('[data-defaults-runtime]')).toContain('Reading this machine’s runtimes');
        await shot('defaults-reading');
        // A runtime read the daemon refused: its sentence, Try again, and the way on is still open.
        await defaultsOf('defaults-failed');
        await tab.waitForSelector('[data-defaults-runtime-error]');
        expect(await tab.innerText('[data-defaults-runtime-error]')).toContain('the catalog is locked');
        await shot('defaults-failed');

        // A link to an account that no longer exists.
        await open('stage=links');
        expect(await tab.innerText('body')).toContain('account removed');
        await shot('links-account-removed');
      } finally {
        await context.close();
      }
    });
});
