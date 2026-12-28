/**
 * A LINK TO GITHUB IN A FERRET'S WORDS OPENS OUR OWN PAGE. The real app, the fake machine whose project is on GitHub
 * (`fixtures/github-links-daemon.ts`, made-up words), Paint.
 *
 * Asserted at 1280: a pull request, a comment of it, a comment on a line, a CI job and an issue pressed in the chat each stand in a tab beside
 * it, at the place the link names, while the chat stays; a repository that is not the project's stays a link to GitHub, and so does any press
 * with Ctrl. A link that is only an address reads as its pull request's number and title, one that somebody named keeps its name. At 390: the page is the whole screen, and its Back leads to the chat again. In an item, a topic and a task the same link is one.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);

const scene = visualScene({
  entry: new URL('../integration/fixtures/d7-scene.tsx', import.meta.url).pathname,
  shots: 'GITHUB_LINKS',
});
const HOME = 'https://github.com/octo-fake/garden';
/** Durian's own stylesheet, which Vite makes and a scene lacks: laid under the page's, as in the app, so tables and code look as they do there. */
const durianStyles = async (page: Page) => {
  const owner = resolve(import.meta.dir, '../../../plugins/conversation');
  const root = dirname(Bun.resolveSync('durian-hypermedia/package.json', owner));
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

    it(`a Markdown file of it is read like its comments, at ${String(width)}, ${scheme}`, () =>
      scene.open({ width, scheme }, async (page, run) => {
        const asked: string[] = [];
        page.on('request', request => asked.push(request.url()));
        await open(page, run.goto, CHAT, scheme);
        await durianStyles(page);
        await press(page, `${HOME}/pull/42`, '[data-pull-header]');
        await page.locator('[data-pull-tab="files"]').first().click();
        const file = page.locator('[data-diff-file="docs/beds.md"]').first();
        await file.locator('[data-diff-view="rendered"]').click();
        const sides = file.locator('[data-pull-file-text]');
        await sides.nth(1).locator('.dh-doc table td').first().waitFor({ timeout: 20_000 });
        await sides.nth(0).locator('.dh-doc table td').first().waitFor({ timeout: 20_000 });
        for (const side of [sides.nth(0), sides.nth(1)]) {
          expect(await side.locator('img, iframe, a[data-fy-reference]').count()).toBe(0);
          // One link leads out; the only others are the headings' own, to a place in this same text.
          const leads = await side.evaluate(root =>
            [...root.querySelectorAll('a')].map(link => {
              const to = link.getAttribute('href') ?? '';
              return to.startsWith('#') && root.querySelector(`[id="${to.slice(1)}"]`) !== null
                ? 'its own heading'
                : to;
            }),
          );
          expect(leads).toEqual(['its own heading', 'https://example.com/pump-book']);
          const said = await side.innerText();
          for (const words of [
            '(https://example.com/pump-book)',
            'the next page',
            'the plan of the beds',
            '<!-- the hours are of summer -->',
            '<script>',
          ])
            expect(said).toContain(words);
        }
        expect(await page.title()).not.toBe('ran');
        expect(asked.filter(url => url.includes('example.com'))).toEqual([]);
        await sides.nth(0).scrollIntoViewIfNeeded();
        await run.shot(page, `${String(width)}-${scheme}-file`);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(run.errors).toEqual([]);
      }));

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
  for (const path of ['/d/ws/agenda/zoe/A60', '/d/ws/topic/A40', '/d/ws/task/F12'])
    it(`${path} opens our page, and Back leads there again`, () =>
      scene.open({ width: 390, scheme: 'dark' }, async (page, run) => {
        await open(page, run.goto, path, 'dark');
        await press(page, `${HOME}/pull/42`, '[data-pull-header]');
        await page.locator('[data-pull-back="link"]').click();
        await page.waitForSelector(`a[data-own-page][href="${HOME}/pull/42"]`, { timeout: 20_000 });
        expect(await page.evaluate(() => location.pathname)).toBe(path);
      }));
});

/**
 * A LINK TO GITHUB IN A FERRET'S WORDS OPENS OUR OWN PAGE. The real app, the fake machine whose project is on GitHub
 * (`fixtures/github-links-daemon.ts`, made-up words), Paint.
 *
 * Asserted at 1280: a pull request, a comment of it, a comment on a line, a CI job and an issue pressed in the chat each stand in a tab beside
 * it, at the place the link names, while the chat stays; a repository that is not the project's stays a link to GitHub, and so does any press
 * with Ctrl. A link that is only an address reads as its pull request's number and title, one that somebody named keeps its name. At 390: the page is the whole screen, and its Back leads to the chat again. In an item, a topic and a task the same link is one.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);

const scene = visualScene({
  entry: new URL('../integration/fixtures/d7-scene.tsx', import.meta.url).pathname,
  shots: 'GITHUB_LINKS',
});
const HOME = 'https://github.com/octo-fake/garden';
/** Durian's own stylesheet, which Vite makes and a scene lacks: laid under the page's, as in the app, so tables and code look as they do there. */
const durianStyles = async (page: Page) => {
  const owner = resolve(import.meta.dir, '../../../plugins/conversation');
  const root = dirname(Bun.resolveSync('durian-hypermedia/package.json', owner));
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

    it(`a Markdown file of it is read like its comments, at ${String(width)}, ${scheme}`, () =>
      scene.open({ width, scheme }, async (page, run) => {
        const asked: string[] = [];
        page.on('request', request => asked.push(request.url()));
        await open(page, run.goto, CHAT, scheme);
        await durianStyles(page);
        await press(page, `${HOME}/pull/42`, '[data-pull-header]');
        await page.locator('[data-pull-tab="files"]').first().click();
        const file = page.locator('[data-diff-file="docs/beds.md"]').first();
        await file.locator('[data-diff-view="rendered"]').click();
        const sides = file.locator('[data-pull-file-text]');
        await sides.nth(1).locator('.dh-doc table td').first().waitFor({ timeout: 20_000 });
        await sides.nth(0).locator('.dh-doc table td').first().waitFor({ timeout: 20_000 });
        for (const side of [sides.nth(0), sides.nth(1)]) {
          expect(await side.locator('img, iframe, a[data-fy-reference]').count()).toBe(0);
          // One link leads out; the only others are the headings' own, to a place in this same text.
          const leads = await side.evaluate(root =>
            [...root.querySelectorAll('a')].map(link => {
              const to = link.getAttribute('href') ?? '';
              return to.startsWith('#') && root.querySelector(`[id="${to.slice(1)}"]`) !== null
                ? 'its own heading'
                : to;
            }),
          );
          expect(leads).toEqual(['its own heading', 'https://example.com/pump-book']);
          const said = await side.innerText();
          for (const words of [
            '(https://example.com/pump-book)',
            'the next page',
            'the plan of the beds',
            '<!-- the hours are of summer -->',
            '<script>',
          ])
            expect(said).toContain(words);
        }
        expect(await page.title()).not.toBe('ran');
        expect(asked.filter(url => url.includes('example.com'))).toEqual([]);
        await sides.nth(0).scrollIntoViewIfNeeded();
        await run.shot(page, `${String(width)}-${scheme}-file`);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(run.errors).toEqual([]);
      }));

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
  for (const path of ['/d/ws/agenda/zoe/A60', '/d/ws/topic/A40', '/d/ws/task/F12'])
    it(`${path} opens our page, and Back leads there again`, () =>
      scene.open({ width: 390, scheme: 'dark' }, async (page, run) => {
        await open(page, run.goto, path, 'dark');
        await press(page, `${HOME}/pull/42`, '[data-pull-header]');
        await page.locator('[data-pull-back="link"]').click();
        await page.waitForSelector(`a[data-own-page][href="${HOME}/pull/42"]`, { timeout: 20_000 });
        expect(await page.evaluate(() => location.pathname)).toBe(path);
      }));
});

const TRIAL_PROJECT = "9f3c2a54-7b1e-4d6a-9c11-2f8e77d3b901";
describe("trial look", () => {
  for (const [width, scheme] of [[1280, 'light'], [390, 'dark']] as const) {
    it(`tables ${String(width)}`, () => scene.open({ width, scheme }, async (page, run) => {
      const cells = (where: string) => page.evaluate(sel => {
        const all = [...document.querySelectorAll(sel + ' table')]; const table = all.at(-1); const cell = table?.querySelector('td'); const head = table?.querySelector('th'); if (table === undefined || !cell || !head) return 'no table';
        const of = (e: Element) => { const c = getComputedStyle(e); const r = document.createRange(); r.selectNodeContents(e); return { pad: c.padding, fromLeft: +(r.getBoundingClientRect().left - e.getBoundingClientRect().left).toFixed(1) }; };
        return { inDurian: table.closest('.dh-doc') !== null, th: of(head), td: of(cell) };
      }, where);
      await open(page, run.goto, CHAT, scheme);
      await page.locator('.dh-doc table td').first().waitFor({ timeout: 20_000 });
      console.log('MEASURE', width, 'chat, no sheet', JSON.stringify(await cells('.dh-doc')));
      await durianStyles(page);
      console.log('MEASURE', width, 'chat, sheet', JSON.stringify(await cells('.dh-doc')));
      await page.locator('.dh-doc table').last().scrollIntoViewIfNeeded(); await run.shot(page, `look-${String(width)}-chat`);
      await press(page, `${HOME}/pull/42`, '[data-pull-header]');
      await page.locator('[data-pull-page] [data-gh-text] .dh-doc table td').first().waitFor({ timeout: 20_000 });
      console.log('MEASURE', width, 'pull, sheet', JSON.stringify(await cells('[data-pull-page] [data-gh-text]')));
      await page.evaluate(() => document.head.querySelector('style')?.remove());
      console.log('MEASURE', width, 'pull, no sheet', JSON.stringify(await cells('[data-pull-page] [data-gh-text]')));
    }));
    it(`back to the files ${String(width)}`, () => scene.open({ width, scheme }, async (page, run) => {
      await run.goto(`/d/ws/projects/${TRIAL_PROJECT}?tab=files&file=plan%2Fbeds.md&${look(scheme)}`);
      const back = page.locator('[data-project-file-back]').first(); await back.waitFor({ timeout: 30_000 }); await settled(page, { within: 20_000 }).catch(() => undefined);
      console.log('MEASURE', width, 'back', JSON.stringify(await back.evaluate(e => { const b = e.getBoundingClientRect(); const row = (e.parentElement as Element).getBoundingClientRect(); return { width: b.width, height: b.height, row: row.height, over: document.documentElement.scrollWidth - window.innerWidth }; })));
      await run.shot(page, `look-${String(width)}-back`);
    }));
  }
});
