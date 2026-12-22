/**
 * ONE LIVE PAGE PER WIDTH for the settings visual tests. The real Settings shell over the sweep's fake machine
 * (`settings-sweep-register.ts` + `settings-shell-scene.tsx`) is built once per file; then every cell of a width shares ONE page:
 * the first `show` loads the app (the one real first paint), every later one switches route and scheme on the LIVE page, the way
 * the app's own links and theme setting do (`pushState` + `popstate`, `data-theme`), instead of a new context and `goto` per case.
 *
 * A test about first paint, a reload or a stored choice does not use this: it keeps its own load.
 */
import { afterAll, beforeAll } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../../support/browser/index.ts';

const here = import.meta.dir;

/** How long the scene may take to build, the first time. */
const BUILD_BUDGET_MS = 300_000;

export interface SweepScene {
  /** The scene server's own origin, once it has started. */
  readonly origin: () => string;
  readonly browser: () => Browser;
}

/**
 * Builds the sweep scene and serves it from this process. Call it where `beforeAll` is legal (the top of a file). `shots` is the
 * directory a file keeps its pictures in (created when set).
 */
export function sweepScene(shots = '', options: { readonly sweep?: boolean } = {}): SweepScene {
  const sweep = options.sweep ?? true;
  let browser: Browser | undefined;
  let directory = '';
  let server: ReturnType<typeof Bun.serve> | undefined;
  beforeAll(async () => {
    browser = await sharedChromium();
    directory = await mkdtemp(join(tmpdir(), 'ferretry-settings-scene-'));
    const entry = join(directory, 'entry.tsx');
    await Bun.write(
      entry,
      `${sweep ? `import { registerSettingsSweep } from ${JSON.stringify(resolve(here, 'settings-sweep-register.ts'))};\nregisterSettingsSweep();\n` : ''}await import(${JSON.stringify(resolve(here, 'settings-shell-scene.tsx'))});\n`,
    );
    const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', entry], {
      cwd: resolve(here, '..'),
      stderr: 'pipe',
      stdout: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) throw new Error(`the settings scene did not build (${code}):\n${stderr}\n${stdout}`);
    const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
    const css = await readFile(manifest.css, 'utf8');
    const js = await readFile(manifest.js, 'utf8');
    const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: request =>
        new URL(request.url).pathname === '/app.js'
          ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
          : new Response(page, { headers: { 'content-type': 'text/html' } }),
    });
    if (shots !== '') await mkdir(shots, { recursive: true });
  }, BUILD_BUDGET_MS);
  afterAll(async () => {
    server?.stop(true);
    if (directory !== '') await rm(directory, { force: true, recursive: true });
  });
  return {
    origin: () => server?.url.origin ?? '',
    browser: () => {
      if (browser === undefined) throw new Error('the browser has not started: ask for it inside a test');
      return browser;
    },
  };
}

const keyOf = (cell: { readonly width: number; readonly height: number }): string => `${cell.width}x${cell.height}`;

/** A cell of a visual matrix: how wide and tall the window is, and which scheme it draws. */
export interface LiveCell {
  /** Cells of one width and height share one page, whatever their name or scheme. */
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly phone: boolean;
  readonly scheme: 'light' | 'dark';
}

export interface LivePage {
  readonly page: Page;
  /** Uncaught page errors since the last `show`. */
  readonly problems: string[];
  /** `console.error` lines since the last `show`. */
  readonly logged: string[];
}

export interface LivePages {
  /**
   * The page of this cell's size showing `path` in this cell's scheme: loaded the first time, switched live after. When the route
   * changes, it returns once the page says something other than it did before (the old route's `.fy-settings-page` is on every route).
   */
  readonly show: (cell: LiveCell, path: string) => Promise<LivePage>;
}

/** Pages for a file's cells, closed after the file. `context` is added to every page's context (a timezone, a locale). */
export function livePages(
  scene: SweepScene,
  context: BrowserContextOptions = {},
  /** Query parameters the scene reads once at load (`real=runtimes`). */
  query = '',
): LivePages {
  const open = new Map<
    string,
    { readonly context: BrowserContext; readonly live: LivePage; path: string | undefined }
  >();
  afterAll(async () => {
    for (const { context: opened } of open.values()) await opened.close();
    open.clear();
  });
  const create = async (cell: LiveCell) => {
    const browserContext = await scene.browser().newContext({
      viewport: { width: cell.width, height: cell.height },
      deviceScaleFactor: cell.phone ? 2 : 1,
      hasTouch: cell.phone,
      isMobile: cell.phone,
      colorScheme: cell.scheme,
      ...context,
    });
    const origin = scene.origin();
    await browserContext.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    const page = await browserContext.newPage();
    const live: LivePage = { page, problems: [], logged: [] };
    page.on('pageerror', error => live.problems.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') live.logged.push(message.text().slice(0, 300));
    });
    const made = { context: browserContext, live, path: undefined as string | undefined };
    open.set(keyOf(cell), made);
    return made;
  };
  return {
    show: async (cell, path) => {
      const entry = open.get(keyOf(cell)) ?? (await create(cell));
      const { page, problems, logged } = entry.live;
      if (entry.path === undefined) {
        // The app loads ONCE for this size: its first paint is the one real load.
        await page.goto(`${scene.origin()}${path}?${query === '' ? '' : `${query}&`}theme=studio-${cell.scheme}`);
      } else {
        const before = await page.evaluate(() => ({
          text: document.getElementById('root')?.innerText ?? '',
          path: window.location.pathname,
        }));
        await page.emulateMedia({ colorScheme: cell.scheme });
        await page.evaluate(
          ({ next, theme }) => {
            (globalThis as { __fyRequests?: string[] }).__fyRequests?.splice(0);
            document.documentElement.dataset.theme = theme;
            window.history.pushState({}, '', next);
            window.dispatchEvent(new PopStateEvent('popstate'));
            // As on a fresh load: the top of the page, nothing focused, the keyboard's starting point at the top.
            for (const scroller of document.querySelectorAll('.fy-main')) scroller.scrollTop = 0;
            window.scrollTo(0, 0);
            (document.activeElement as HTMLElement | null)?.blur();
            document.body.setAttribute('tabindex', '-1');
            document.body.focus();
            document.body.removeAttribute('tabindex');
          },
          { next: path, theme: `studio-${cell.scheme}` },
        );
        // The app may sit elsewhere than the last `show` left it (a click moved it): judge the move by where it WAS.
        if (before.path !== path)
          await page.waitForFunction(was => (document.getElementById('root')?.innerText ?? '') !== was, before.text, {
            timeout: 30_000,
          });
        problems.splice(0);
        logged.splice(0);
      }
      entry.path = path;
      return entry.live;
    },
  };
}
