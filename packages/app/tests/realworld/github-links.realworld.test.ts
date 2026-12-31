/**
 * A LINK TO GITHUB IN A FERRET'S WORDS OPENS OUR OWN PAGE. The real app, the fake machine whose project is on GitHub
 * (`fixtures/github-links-daemon.ts`, made-up words), Paint.
 *
 * Asserted at 1280: a pull request, a comment of it, a comment on a line, a CI job and an issue pressed in the chat each stand in a tab beside
 * it, at the place the link names, while the chat stays; a repository that is not the project's stays a link to GitHub, and so does any press
 * with Ctrl. A link that is only an address reads as its pull request's number and title, one that somebody named keeps its name. At 390: the page is the whole screen, and its Back leads to the chat again. In an item, a topic and a task the same link is one.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { scopedStyles } from '../../scripts/vite-durian-diff.ts';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);

const scene = visualScene({
  entry: new URL('../integration/fixtures/d7-scene.tsx', import.meta.url).pathname,
  shots: 'GITHUB_LINKS',
});
const HOME = 'https://github.com/octo-fake/garden';
/** The two files a mermaid diagram is drawn with (the hash-pinned frame and the library), made as the app's build makes them, in a folder of this run. */
let shellFiles = '';
beforeAll(() => {
  shellFiles = mkdtempSync(join(tmpdir(), 'ferretry-links-shell-'));
  const builder = resolve(import.meta.dir, '../../scripts/build-fy-render-libs.ts');
  const script = `import { buildFyRenderShell } from ${JSON.stringify(builder)}; await buildFyRenderShell(${JSON.stringify(shellFiles)});`;
  execFileSync(process.execPath, ['--eval', script], { env: { PATH: process.env.PATH ?? '' }, stdio: 'pipe' });
}, 240_000);
afterAll(() => {
  if (shellFiles !== '') rmSync(shellFiles, { force: true, recursive: true });
});
const diagramShell = async (page: Page) => {
  await page.route('**/fy-render-{sandbox.html,mermaid.js}', route =>
    route.fulfill({
      path: join(shellFiles, new URL(route.request().url()).pathname),
      headers: route.request().url().endsWith('.html')
        ? {
            'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
            'content-type': 'text/html; charset=utf-8',
          }
        : { 'content-type': 'text/javascript' },
    }),
  );
};
/** Durian's own stylesheet, which Vite makes and a scene lacks: laid under the page's, as in the app, so tables and code look as they do there. */
const durianStyles = async (page: Page) => {
  const owner = resolve(import.meta.dir, '../../../plugins/conversation');
  const root = dirname(Bun.resolveSync('durian-markdown/package.json', owner));
  // The package's own script, in a child that is handed nothing but the path, as the app's build runs it.
  const script = `import { buildCss } from ${JSON.stringify(join(root, 'scripts/build-css.ts'))}; process.stdout.write(buildCss());`;
  const css = execFileSync(process.execPath, ['--eval', script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '' },
    maxBuffer: 16 * 1024 * 1024,
  });
  await page.evaluate(text => {
    const sheet = document.createElement('style');
    sheet.textContent = text;
    document.head.prepend(sheet);
  }, css);
};
/** Durian's DIFF stylesheet (the viewer's own sheet of the one package), made by its own script and laid under `.fy-dh12` as the app's build does (`vite-durian-diff.ts`), after the app's own sheet: it comes with the viewer's chunk. */
const durianDiffStyles = async (page: Page) => {
  const owner = resolve(import.meta.dir, '../../../plugins/conversation');
  const root = dirname(Bun.resolveSync('durian-markdown/package.json', owner));
  const script = `import { buildCss } from ${JSON.stringify(join(root, 'scripts/build-css.ts'))}; process.stdout.write(buildCss());`;
  const css = execFileSync(process.execPath, ['--eval', script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '' },
    maxBuffer: 16 * 1024 * 1024,
  });
  await page.evaluate(text => {
    const sheet = document.createElement('style');
    sheet.textContent = text;
    document.head.append(sheet);
  }, scopedStyles(css));
};
/**
 * THE VIEWER AS THE PACKAGE MAKES IT: one of it for the file, its two switches in view and working, the change marked, every part of the garden's
 * book drawn in both versions, and nothing asked of the address a part or a picture names.
 */
const viewerAsItIs = async (viewer: Locator, asked: readonly string[]) => {
  expect(await viewer.locator('.dh-diff').count()).toBe(1);
  expect(await viewer.locator('.dh-seg:visible').count()).toBe(2);
  expect(await viewer.locator('.dh-del').first().innerText()).toContain('hand');
  expect(await viewer.locator('.dh-ins').first().innerText()).toContain('timer');
  for (const side of ['old', 'new'])
    for (const part of ['.fx-list', '.term', '.dh-mermaid', '.stg', '.chart'])
      expect(
        await viewer.locator(`.dh-cell[data-side="${side}"] ${part}`).count(),
        `${part} in the ${side} version`,
      ).toBeGreaterThan(0);
  expect(await viewer.locator('.dh-error').count(), 'a part that is not shown').toBe(0);
  // Every diagram is drawn, by the renderer of the chat: a picture, not its source.
  for (const at of [0, 1])
    await viewer
      .locator('.dh-mermaid')
      .nth(at)
      .locator('img[src^="data:image/svg"]')
      .first()
      .waitFor({ timeout: 40_000 });
  expect(await viewer.locator('.dh-fallback, iframe[src], form, a[data-fy-reference]').count()).toBe(0);
  expect(asked.filter(url => url.includes('example.com'))).toEqual([]);
};
const look = (scheme: string) => `github=1&theme=watercolour-${scheme}&style=paint&mode=${scheme}`;
const CHAT = '/d/ws/ferrets/zoe/chat';

const open = async (page: Page, goto: (path: string) => Promise<void>, path: string, scheme: string) => {
  await goto(`${path}?${look(scheme)}`);
  await page.waitForSelector(`a[data-own-page][href^="${HOME}"]`, { timeout: 30_000 });
  await settled(page, { within: 30_000 }).catch(() => undefined);
};
/** Presses the link and waits for what it leads to, in view. */
const press = async (page: Page, href: string, lands: string, within = '') => {
  await page.locator(`${within} a[data-own-page][href="${href}"]`).first().click();
  const place = page.locator(lands).first();
  await place.waitFor({ timeout: 20_000 });
  await page.waitForTimeout(400);
  const seen = await place.evaluate(element => {
    const box = element.getBoundingClientRect();
    return box.height > 0 && box.bottom > 0 && box.top < window.innerHeight;
  });
  expect(seen, `${lands} is in view`).toBe(true);
  // However far down the link led, the way back is in view, and nothing of the page shows above it.
  const back = await page
    .locator('[data-pull-back]:visible')
    .first()
    .evaluate(button => {
      let bar: Element = button;
      while (getComputedStyle(bar).position !== 'sticky' && bar.parentElement !== null) bar = bar.parentElement;
      let scroller: Element | null = bar.parentElement;
      while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight + 1) scroller = scroller.parentElement;
      const box = bar.getBoundingClientRect();
      const own = button.getBoundingClientRect();
      const hit = document.elementFromPoint(own.left + own.width / 2, own.top + own.height / 2);
      const top = scroller === null ? box.top : scroller.getBoundingClientRect().top + scroller.clientTop;
      return {
        seen: hit !== null && button.contains(hit),
        above: scroller !== null && scroller.scrollTop > 0 ? Math.round(box.top - top) : 0,
      };
    });
  expect(back, `the way back from ${lands}`).toEqual({ seen: true, above: 0 });
};
const tabs = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].map(tab => (tab.textContent ?? '').trim()),
  );

const PLACES: readonly (readonly [string, string, string, string])[] = [
  ['pull', `${HOME}/pull/42`, '[data-pull-header]', '#42'],
  ['comment', `${HOME}/pull/42#issuecomment-18`, '[data-gh-here][data-gh-at="issuecomment-18"]', '#42'],
  ['line', `${HOME}/pull/42#discussion_r7`, '[data-gh-here][data-gh-at="discussion_r7"]', '#42'],
  ['job', `${HOME}/actions/runs/1002/job/5`, '[data-gh-here][data-ci-job="5"]', 'Garden checks'],
  ['issue', `${HOME}/issues/12`, '[data-issue-header]', 'Issue #12'],
];

/** The words of the first link to `href`, as a person reads them. */
const words = async (page: Page, href: string): Promise<string> =>
  (await page.locator(`a[data-own-page][href="${href}"]`).first().innerText()).replace(/\s+/gu, ' ').trim();

describe('links to GitHub in the chat', () => {
  for (const scheme of ['dark', 'light'] as const) {
    it(`each opens its own tab beside the chat at 1280, ${scheme}`, () =>
      scene.open({ width: 1280, scheme }, async (page, run) => {
        await open(page, run.goto, CHAT, scheme);
        await page.waitForSelector('a[data-own-page] [data-link-label="pull"] [data-link-ci="failing"]', {
          timeout: 20_000,
        });
        expect(await words(page, `${HOME}/pull/42`)).toStartWith('#42 Water the beds by a timer');
        expect(await words(page, `${HOME}/issues/12`)).toBe('the leaking hose');
        await run.shot(page, `1280-${scheme}-chat`);
        for (const [name, href, lands, tab] of PLACES) {
          await press(page, href, lands);
          expect((await tabs(page)).join('|'), name).toContain(tab);
          expect(await page.evaluate(() => location.pathname)).toBe(CHAT);
          await run.shot(page, `1280-${scheme}-${name}`);
        }
        expect(run.errors).toEqual([]);
      }));

    it(`each is a whole page with a way back at 390, ${scheme}`, () =>
      scene.open({ width: 390, scheme }, async (page, run) => {
        await open(page, run.goto, CHAT, scheme);
        await run.shot(page, `390-${scheme}-chat`);
        for (const [name, href, lands] of PLACES) {
          await press(page, href, lands);
          expect(await page.evaluate(() => location.pathname), name).toContain('/pulls/');
          await run.shot(page, `390-${scheme}-${name}`);
          await page.locator('[data-pull-back="link"]').click();
          await page.waitForSelector(`a[data-own-page][href="${HOME}/pull/42"]`, { timeout: 20_000 });
          expect(await page.evaluate(() => location.pathname), name).toBe(CHAT);
        }
        expect(run.errors).toEqual([]);
      }));
  }

  it('another repository, and a press with Ctrl, go to GitHub', () =>
    scene.open({ width: 1280, scheme: 'dark' }, async (page, run) => {
      await open(page, run.goto, CHAT, 'dark');
      const other = page.locator('a[href="https://github.com/someone-fake/other/pull/3"]').first();
      expect(await other.getAttribute('data-own-page')).toBeNull();
      const before = (await tabs(page)).join('|');
      const [opened] = await Promise.all([
        page.context().waitForEvent('page'),
        page
          .locator(`a[data-own-page][href="${HOME}/pull/42"]`)
          .first()
          .click({ modifiers: ['Control'] }),
      ]);
      await opened.close();
      expect((await tabs(page)).join('|')).toBe(before);
      expect(await page.locator('[data-pull-header]').count()).toBe(0);
    }));
});

describe('the red check of a pull request', () => {
  for (const [width, scheme] of [
    [1280, 'dark'],
    [1280, 'light'],
    [390, 'dark'],
    [390, 'light'],
  ] as const)
    it(`leads to its job, the end of its log in view, at ${String(width)}, ${scheme}`, () =>
      scene.open({ width, scheme }, async (page, run) => {
        await open(page, run.goto, CHAT, scheme);
        await press(page, `${HOME}/pull/42`, '[data-pull-header]');
        await page.locator('[data-pull-tab="ci"]').first().click();
        await press(
          page,
          `${HOME}/actions/runs/1002/job/5`,
          '[data-ci-job="5"] [data-ci-log-ready]',
          '[data-pull-ci-tab]',
        );
        const line = (words: string) => page.locator('[data-ci-log-line]', { hasText: words }).first();
        await line('The pump test ended with exit code 1.').waitFor({ timeout: 20_000 });
        // Its box stands at the end: the last line is inside the box's own window.
        const inBox = await line('The pump test ended').evaluate(row => {
          const box = row.closest('section[tabindex]')?.getBoundingClientRect();
          const own = row.getBoundingClientRect();
          return box !== undefined && own.top >= box.top - 1 && own.bottom <= box.bottom + 1;
        });
        expect(inBox).toBe(true);
        /** On the screen itself, not only in the box: nothing lies over it at its place. */
        const seen = (selector: string) =>
          page.waitForFunction(
            wanted => {
              const row = [...document.querySelectorAll(wanted)].at(-1);
              const own = row?.getBoundingClientRect();
              if (row === undefined || own === undefined) return false;
              const at = document.elementFromPoint(own.left + 4, own.top + own.height / 2);
              return own.bottom <= window.innerHeight && at !== null && row.contains(at);
            },
            selector,
            { timeout: 10_000 },
          );
        await seen('[data-ci-log-line="402"]');
        await run.shot(page, `${String(width)}-${scheme}-log`);
        await page.locator('[data-ci-log-search]').first().fill('no water');
        await page.keyboard.press('Enter');
        await page.locator('[data-ci-log-here] mark').waitFor({ timeout: 10_000 });
        await seen('[data-ci-log-here]');
        await run.shot(page, `${String(width)}-${scheme}-search`);
        // The log of two steps that ended together folds open under the last of them.
        const row = (number: number) => page.locator(`[data-ci-step="${String(number)}"]`);
        await row(4).locator('button[aria-expanded]').click();
        await row(5).locator('[data-ci-log-line="2"]').waitFor({ timeout: 10_000 });
        const under = await row(5).evaluate(each => {
          const head = each.querySelector('button[aria-expanded]')?.getBoundingClientRect();
          const box = each.querySelector('[data-ci-log-box]')?.getBoundingClientRect();
          const copy = each.querySelector('[data-onboarding-copy]')?.getBoundingClientRect();
          return {
            below: head !== undefined && box !== undefined && box.top >= head.bottom - 1,
            touch: Math.min(head?.height ?? 0, copy?.height ?? 0, copy?.width ?? 0),
            apart: head !== undefined && copy !== undefined && copy.left >= head.right - 1,
          };
        });
        expect([under.below, under.apart]).toEqual([true, true]);
        if (width === 390) expect(under.touch).toBeGreaterThanOrEqual(44);
        await run.shot(page, `${String(width)}-${scheme}-shared`);
        // Nothing pushes the page sideways.
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(run.errors).toEqual([]);
      }));
});

describe('the text of a pull request and of an issue', () => {
  for (const [width, scheme] of [
    [1280, 'dark'],
    [1280, 'light'],
    [390, 'dark'],
    [390, 'light'],
  ] as const) {
    it(`is drawn as the chat draws it, and lends a stranger nothing, at ${String(width)}, ${scheme}`, () =>
      scene.open({ width, scheme }, async (page, run) => {
        const asked: string[] = [];
        page.on('request', request => asked.push(request.url()));
        await open(page, run.goto, CHAT, scheme);
        await durianStyles(page);
        await press(page, `${HOME}/pull/42`, '[data-pull-header]');
        const text = page.locator('[data-pull-page] [data-gh-text]').first();
        await text.locator('.dh-doc table td').first().waitFor({ timeout: 20_000 });
        await text.locator('.code-block').first().waitFor({ timeout: 20_000 });
        expect(await text.locator('img, iframe, a[data-fy-reference], h1, h2').count()).toBe(0);
        // The old reader's rules for code and tables do not lie over the chat's.
        expect(await page.locator('.md .dh-doc').count()).toBe(0);
        const inside = await text
          .locator('.code-block')
          .first()
          .evaluate(box => {
            const code = box.querySelector('pre')?.getBoundingClientRect();
            const own = box.getBoundingClientRect();
            return code !== undefined && code.left >= own.left && code.right <= own.right + 1;
          });
        expect(inside, 'the code stays in its box').toBe(true);
        expect(await text.innerText()).toContain('(https://example.com/pump-book)');
        expect(await text.innerText()).toContain('the plan of the beds');
        expect(asked.filter(url => url.includes('example.com'))).toEqual([]);
        await text.locator('table').first().scrollIntoViewIfNeeded();
        await run.shot(page, `${String(width)}-${scheme}-text`);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(run.errors).toEqual([]);
      }));

    it(`a Markdown file of it is drawn by Durian's diff and read like its comments, at ${String(width)}, ${scheme}`, () =>
      scene.open({ width, scheme }, async (page, run) => {
        const asked: string[] = [];
        const told: string[] = [];
        page.on('console', message => {
          if (['warning', 'error'].includes(message.type())) told.push(message.text().slice(0, 300));
        });
        page.on('request', request => asked.push(request.url()));
        await diagramShell(page);
        await open(page, run.goto, CHAT, scheme);
        await durianStyles(page);
        await durianDiffStyles(page);
        await press(page, `${HOME}/pull/42`, '[data-pull-header]');
        await page.locator('[data-pull-tab="files"]').first().click();
        const file = page.locator('[data-diff-file="docs/beds.md"]').first();
        // One bar over every file (`diff-view-bar.tsx`): Code or Rendered.
        await page.locator('[data-diff-bar]').first().getByText('Rendered', { exact: true }).click();
        // A file's text is read when the file is near the screen: bring it there.
        await file.scrollIntoViewIfNeeded();
        const viewer = file.locator('[data-md-diff="stranger"]');
        await viewer
          .locator('.dh-doc')
          .first()
          .waitFor({ timeout: 30_000 })
          .catch(async (error: unknown) => {
            const said = await file.innerText().catch(() => '');
            throw new Error(
              `the viewer did not draw. The file says: ${said.slice(0, 700)} | the page said: ${told.slice(0, 5).join(' // ')}`,
              { cause: error },
            );
          });
        // The change is SEEN: the word taken out and the words put in are marked, and the viewer does not say there is none.
        expect(await viewer.locator('.dh-del').first().innerText()).toContain('old');
        expect(await viewer.locator('.dh-ins').first().innerText()).toContain('hours');
        expect(await viewer.innerText()).not.toMatch(/no changes/iu);
        // One frame and one head: the viewer's own. Of our card only the row of the file is left, with no frame round both.
        expect(await file.evaluate(card => getComputedStyle(card).borderTopWidth)).toBe('0px');
        expect(await viewer.locator('.dh-diff').count()).toBe(1);
        expect(await viewer.locator('.dh-seg:visible').count()).toBe(2);
        // A stranger's text: nothing is drawn that asks or runs.
        expect(await viewer.locator('img, iframe, a[data-fy-reference], video, audio, form, input').count()).toBe(0);
        // The links that lead out are OUR link (it says where it goes); the others are the headings' own, to a place in this same text.
        const leads = await viewer.evaluate(root =>
          [...root.querySelectorAll('a')].map(link => {
            const to = link.getAttribute('href') ?? '';
            if (to.startsWith('#')) return 'its own heading';
            return link.hasAttribute('data-gh-link') ? to : `NOT OURS ${to}`;
          }),
        );
        for (const lead of leads)
          expect(['its own heading', 'https://example.com/pump-book', 'https://example.com/old-pump-book']).toContain(
            lead,
          );
        expect(leads).toContain('https://example.com/pump-book');
        expect(await page.title()).not.toBe('ran');
        expect(asked.filter(url => url.includes('example.com'))).toEqual([]);
        await viewer.scrollIntoViewIfNeeded();
        await run.shot(page, `${String(width)}-${scheme}-file`);
        // A Durian Markdown file: its parts are drawn, in one column and in two.
        const book = page.locator('[data-diff-file="docs/garden.dh.md"] [data-md-diff="stranger"]').first();
        // Tall enough to see all of it in one picture.
        await page.setViewportSize({ width, height: 5_200 });
        await page.locator('[data-diff-file="docs/garden.dh.md"]').first().scrollIntoViewIfNeeded();
        await book.locator('.dh-doc').first().waitFor({ timeout: 30_000 });
        await page.waitForTimeout(2000);
        await run.shot(page, `${String(width)}-${scheme}-book`);
        await viewerAsItIs(book, asked);
        // The panel as wide as the window: two columns by themselves, a part beside its old self.
        if (width === 1280) {
          await page.locator('[data-side-expand="off"]').first().click();
          await page.waitForTimeout(500);
        }
        for (const layout of ['Unified', 'Split'] as const) {
          await book.getByRole('button', { name: layout, exact: true }).click();
          await page.waitForTimeout(3000);
          await run.shot(page, `${String(width)}-${scheme}-book-${layout.toLowerCase()}`);
        }
        await book.getByRole('button', { name: 'Raw', exact: true }).click();
        await run.shot(page, `${String(width)}-${scheme}-book-raw`);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(run.errors).toEqual([]);
      }));

    // The cap of browser time is full: the change of a ferret is seen at one width dark and one width light; the other looks are in the units.
    ((width === 1280 && scheme === 'dark') || (width === 390 && scheme === 'light') ? it : it.skip)(
      `a ferret's own Markdown change is drawn by the same viewer, at ${String(width)}, ${scheme}`,
      () =>
        scene.open({ width, scheme }, async (page, run) => {
          const asked: string[] = [];
          const told: string[] = [];
          page.on('console', message => {
            if (['warning', 'error'].includes(message.type())) told.push(message.text().slice(0, 300));
          });
          page.on('request', request => asked.push(request.url()));
          await diagramShell(page);
          await page.setViewportSize({ width, height: 5_200 });
          await run.goto(`${CHAT}?file=docs/garden.dh.md&${look(scheme)}`);
          await durianStyles(page);
          await durianDiffStyles(page);
          await settled(page, { within: 30_000 }).catch(() => undefined);
          // The file opens drawn as itself: the git diff button of its toolbar shows the change.
          await page.getByRole('button', { name: 'Show git diff for docs/garden.dh.md' }).click({ timeout: 30_000 });
          // What the file's plain reading asked is the file reader's own; from here on, only the diff viewer is looked at.
          asked.length = 0;
          // The file's own bar over a change: Code or Rendered.
          await page
            .locator('[data-diff-bar]')
            .first()
            .getByText('Rendered', { exact: true })
            .click({ timeout: 20_000 })
            .catch(async (error: unknown) => {
              await run.shot(page, `${String(width)}-${scheme}-changes-not-found`);
              const said = await page
                .locator('body')
                .innerText()
                .catch(() => '');
              throw new Error(
                `no Rendered bar: ${said.slice(0, 900)} | ${told.slice(0, 4).join(' // ')} | asked ${asked.filter(url => url.includes('/fs')).join(' ')}`,
                { cause: error },
              );
            });
          const viewer = page.locator('[data-md-diff="own"]');
          await viewer
            .locator('.dh-doc')
            .first()
            .waitFor({ timeout: 30_000 })
            .catch(async (error: unknown) => {
              const said = await page
                .locator('body')
                .innerText()
                .catch(() => '');
              throw new Error(
                `the change did not draw: ${said.slice(0, 600)} | the page said: ${told.slice(0, 4).join(' // ')}`,
                {
                  cause: error,
                },
              );
            });
          await viewerAsItIs(viewer, asked);
          await run.shot(page, `${String(width)}-${scheme}-changes`);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          expect(run.errors).toEqual([]);
        }),
    );
    it(`an issue takes a comment as the account on the button, at ${String(width)}, ${scheme}`, () =>
      scene.open({ width, scheme }, async (page, run) => {
        await open(page, run.goto, CHAT, scheme);
        await press(page, `${HOME}/issues/12`, '[data-issue-header]');
        expect(await page.locator('[data-issue-state]').first().textContent()).toBe('Open');
        await page.locator('[data-issue-page] [data-compose-open]').first().click();
        await page.locator('[data-compose-box]').first().fill('The timer stops it since this morning.');
        await run.shot(page, `${String(width)}-${scheme}-comment`);
        await page.getByRole('button', { name: 'Post as @dora-fake' }).first().click();
        await page.locator('[data-compose-posted="10"]').first().waitFor({ timeout: 10_000 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(run.errors).toEqual([]);
      }));
  }
});

describe('the same link in an item, a topic and a task', () => {
  // An item stands over its ferret's chat, and that chat's words hold the same link: the item's own is the one that is pressed and waited for.
  const PLACES = { '/d/ws/agenda/zoe/A60': '[data-ask-page]', '/d/ws/topic/A40': '', '/d/ws/task/F12': '' };
  for (const [path, within] of Object.entries(PLACES))
    it(`${path} opens our page, and Back leads there again`, () =>
      scene.open({ width: 390, scheme: 'dark' }, async (page, run) => {
        await open(page, run.goto, path, 'dark');
        await press(page, `${HOME}/pull/42`, '[data-pull-header]', within);
        await page.locator('[data-pull-back="link"]').click();
        await page.waitForSelector(`${within} a[data-own-page][href="${HOME}/pull/42"]`, { timeout: 20_000 });
        expect(await page.evaluate(() => location.pathname)).toBe(path);
      }));

  it('on a wide window the pull request is a tab beside the chat, and the item stays open', () =>
    scene.open({ width: 1280, scheme: 'dark' }, async (page, run) => {
      const path = '/d/ws/agenda/zoe/A60';
      await open(page, run.goto, path, 'dark');
      await page.locator(`[data-ask-page] a[data-own-page][href="${HOME}/pull/42"]`).first().click();
      const head = page.locator('.fy-ferret-side [data-pull-header]').first();
      await head.waitFor({ timeout: 20_000 });
      const inSight = await head.evaluate(element => {
        const box = element.getBoundingClientRect();
        const at = document.elementFromPoint(box.left + 40, box.top + box.height / 2);
        return at !== null && element.contains(at);
      });
      expect(inSight, 'the tab is in sight, not under the item').toBe(true);
      expect(await page.locator('.fy-overlay [data-ask-page]').isVisible(), 'the item is still open').toBe(true);
      expect(await page.evaluate(() => location.pathname)).toBe(path);
    }));
});
