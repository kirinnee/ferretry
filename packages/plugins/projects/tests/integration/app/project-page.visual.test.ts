/**
 * The project page in a real browser, over fake data, on a phone (390, light): every state (the eight tabs and the gear, the "needs you" strip in
 * its variants, the quiet page, the own-plugins-only page) fits the screen, never scrolls sideways, keeps every tab and strip button a
 * 44 px target and draws no console error. One test: the other widths and the dark scheme were deleted (visual-cut-1).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import { PHONE_LONG_START_NAME } from '../../../app/features/project-page/project-header.tsx';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-project-page-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/project-page-scene.tsx'],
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

/** Each view: its query, what must be on screen first, and what the page must say. */
const VIEWS: Readonly<Record<string, { query: string; ready: string; says: string }>> = {
  overview: { query: 'tab=overview', ready: '[data-project-needs]', says: 'Ferrets' },
  board: { query: 'tab=board', ready: '[data-project-tabpanel="board"] section', says: 'Fix the flaky retry' },
  prs: { query: 'tab=prs', ready: '[data-project-tabpanel="prs"] section', says: 'PRs & CI' },
  ferrets: { query: 'tab=ferrets', ready: '[data-project-agents="ready"]', says: 'Hayden' },
  files: { query: 'tab=files', ready: '[data-project-tabpanel="files"] section', says: 'Files' },
  ci: { query: 'tab=ci', ready: '[data-project-tabpanel="ci"] section', says: 'CI' },
  'old-runs': { query: 'tab=runs', ready: '[data-project-tabpanel="ci"] section', says: 'CI' },
  'old-more': { query: 'tab=more', ready: '[data-project-tabpanel="settings"]', says: 'Folder' },
  'old-releases': {
    query: 'tab=prs&section=releases',
    ready: '[data-project-tabpanel="releases"] section',
    says: 'Releases',
  },
  'old-issues': { query: 'tab=prs&section=issues', ready: '[data-project-tabpanel="issues"] section', says: 'Issues' },
  'old-find': { query: 'find=src', ready: '[data-project-tabpanel="files"] section', says: 'Files' },
  settings: { query: 'tab=settings', ready: '[data-project-tabpanel="settings"]', says: 'Folder' },
  'failed-strip': { query: 'tab=overview&needs=failed', ready: '[data-project-needs]', says: 'Couldn’t check PRs' },
  'asks-only': { query: 'tab=overview&needs=asks', ready: '[data-project-needs]', says: '2 asks' },
  quiet: { query: 'tab=ferrets&needs=none', ready: '[data-project-agents="ready"]', says: 'lantern' },
  'own-plugins-only': {
    query: 'plugins=none&tab=ferrets',
    ready: '[data-project-tabpanel="ferrets"]',
    says: 'Active ferrets',
  },
};

describe('the project page', () => {
  it('fits every state on a phone with no sideways scroll, 44 px targets and no console error', async () => {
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
    try {
      for (const [name, view] of Object.entries(VIEWS)) {
        await tab.goto(`${origin}/?theme=studio-light&${view.query}`);
        await tab.waitForSelector(view.ready, { timeout: 15_000 });
        const m = await tab.evaluate(() => {
          const scene = document.querySelector('[data-scene-ready]') as HTMLElement;
          const bar = scene.querySelector('[role="tablist"]');
          // The tab bar scrolls inside itself, so what it holds is measured by the bar's own edge, not by each tab.
          const widest = [...scene.querySelectorAll<HTMLElement>('*')]
            .filter(node => bar === null || !bar.contains(node) || node === bar)
            .reduce((right, node) => Math.max(right, node.getBoundingClientRect().right), 0);
          const smallTargets = [
            ...scene.querySelectorAll<HTMLElement>('[role="tab"], [data-project-need], [data-project-start]'),
          ]
            .map(node => ({ what: node.textContent?.trim() ?? '', height: node.getBoundingClientRect().height }))
            .filter(target => target.height < 43.5);
          return {
            text: scene.textContent ?? '',
            widest,
            viewportWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            tabs: [...scene.querySelectorAll('[role="tab"]')].map(node => node.textContent),
            selected: scene.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? null,
            strip: scene.querySelector('[data-project-needs]')?.textContent ?? null,
            facts: scene.querySelector('[data-project-facts]')?.textContent ?? '',
            headHeight: Math.round(scene.querySelector('[data-project-head]')?.getBoundingClientRect().height ?? -1),
            tabsTop: Math.round(scene.querySelector('[role="tablist"]')?.getBoundingClientRect().top ?? -1),
            dotsHidden: scene.querySelector<HTMLElement>('[data-project-more-panel]')?.hidden ?? false,
            dotsDrawn:
              (scene.querySelector<HTMLElement>('[data-project-more-panel]')?.getClientRects().length ?? 0) > 0,
            nameBox: (() => {
              const name = scene.querySelector<HTMLElement>('[data-project-head] [data-project-switch-open] > span');
              if (name === null) return null;
              const read = () => ({
                width: Math.round(name.getBoundingClientRect().width),
                cut: name.scrollWidth > name.clientWidth + 1,
              });
              const own = { text: name.textContent ?? '', ...read() };
              const kept = name.textContent;
              name.textContent = 'Harbour timetable';
              const long = { text: name.textContent, ...read() };
              name.textContent = kept;
              return { own, long };
            })(),
            startText: (() => {
              const start = scene.querySelector<HTMLElement>('[data-project-start]');
              const seen = [...(start?.querySelectorAll('span') ?? [])]
                .filter(span => span.getClientRects().length > 0)
                .map(span => span.textContent);
              return { seen, width: Math.round(start?.getBoundingClientRect().width ?? 0) };
            })(),
            smallTargets,
          };
        });
        expect(m.text).toContain(view.says);
        expect(m.widest).toBeLessThanOrEqual(m.viewportWidth + 0.5);
        expect(m.scrollWidth).toBeLessThanOrEqual(PHONE.width);
        expect(m.smallTargets).toEqual([]);
        process.stdout.write(`J1 ${name}: head ${m.headHeight} px, tabs at ${m.tabsTop} px\n`);
        // The head is TWO lines on a phone (natalie, 26 Dec: line one the way back, the whole name, the gear, Start and the dots; line two the tabs alone), 92 px measured; the extras still wait behind the dots.
        expect(m.headHeight, `${name}: the head is two lines`).toBeLessThanOrEqual(100);
        expect(m.dotsHidden, `${name}: the extras are behind the three dots`).toBe(true);
        expect(m.dotsDrawn, `${name}: the closed panel is not drawn at all`).toBe(false);
        process.stdout.write(`J1 ${name}: name ${JSON.stringify(m.nameBox)} start ${JSON.stringify(m.startText)}\n`);
        expect(
          m.startText.seen,
          `${name}: on a phone the name comes first: long words only beside a very short name`,
        ).toEqual([(m.nameBox?.own.text.length ?? 99) <= PHONE_LONG_START_NAME ? 'Start a ferret' : 'Start']);
        if (name === 'board') {
          await tab.click('[data-project-more]');
          const open = await tab.evaluate(() => {
            const panel = document.querySelector<HTMLElement>('[data-project-more-panel]');
            const box = panel?.getBoundingClientRect();
            return {
              drawn: (panel?.getClientRects().length ?? 0) > 0,
              left: Math.round(box?.left ?? -1),
              right: Math.round(box?.right ?? -1),
              width: window.innerWidth,
            };
          });
          process.stdout.write(`J1 open panel: ${JSON.stringify(open)}\n`);
          expect(open.drawn, 'open: the panel is drawn').toBe(true);
          expect(open.left >= 0 && open.right <= open.width, 'open: inside the window at 390').toBe(true);
          await tab.click('[data-project-more]');
        }
        expect(m.facts).toContain('@fake-octo');
        expect(m.facts).toContain('zinc');
        expect(m.facts).toContain('active');
        if (name === 'overview') {
          expect(m.tabs).toEqual(['Overview', 'PRs', 'CI', 'Board', 'Files', 'Ferrets', 'Issues', 'Releases']);
          expect(m.selected).toBe('Overview');
          expect(m.strip).toContain('2 asks');
          expect(m.strip).toContain('1 red check');
        }
        if (name === 'settings') {
          // The six cards: each link is a 44 px target inside the screen (two columns on the phone).
          const links = await tab.evaluate(() =>
            [
              ...document.querySelectorAll<HTMLElement>('[data-project-settings-card] [data-project-settings-link]'),
            ].map(node => ({
              id: node.dataset.projectSettingsLink,
              height: node.getBoundingClientRect().height,
              right: node.getBoundingClientRect().right,
            })),
          );
          expect(links.map(link => link.id)).toEqual(['folder', 'repositories', 'account', 'merging', 'limits']);
          for (const link of links) {
            expect(link.height).toBeGreaterThanOrEqual(43.5);
            expect(link.right).toBeLessThanOrEqual(PHONE.width);
          }
        }
        if (name === 'failed-strip') expect(m.strip).toContain('Couldn’t check PRs');
        if (name === 'quiet') expect(m.strip).toBeNull();
        if (name === 'own-plugins-only') expect(m.tabs).toEqual(['Overview', 'Files', 'Ferrets']);
      }
      expect(errors, 'no console error').toEqual([]);
    } finally {
      await context.close();
    }
  });
});
