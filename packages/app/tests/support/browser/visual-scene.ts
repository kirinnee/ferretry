/**
 * ONE VISUAL SCENE, owned in one place. About 340 visual tests each hand-wrote the same ~55 lines: build the scene child, a
 * temp directory, a `Bun.serve`, the html page, a network block that lets only the server's own origin through, a
 * `<shots>_SHOTS_DIR`, page-error collection and cleanup. `visualScene({ entry })` is that, once.
 *
 *   const scene = visualScene({ entry: 'fixtures/pack-scene.tsx', from: import.meta.dir, shots: 'PACK_SETTINGS' });
 *   for (const cell of cells(MATRIX))
 *     it(`fits (${cell.width}, ${cell.scheme})`, () =>
 *       scene.open(cell, async (page, run) => {
 *         await run.goto(`/?theme=studio-${cell.scheme}`);
 *         await page.waitForSelector('[data-pack-settings]');
 *         await settled(page);
 *         await run.shot(page, `${cell.width}-${cell.scheme}`);
 *       }));
 *
 * Call it where `beforeAll` is legal (the top of the file, or a `describe`): it registers the hooks that start the scene and
 * stop it. It uses `sharedChromium` and never closes the browser: a test file owns its contexts, never the process's browser.
 *
 * `server: true` runs the real-app scene server (`sceneServerCommand`, Vite) instead of building one bundle: pages are the
 * app's own routes (`/d/ws/...`) rather than one `/`.
 */
import { afterAll, beforeAll } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { BrowserContext, BrowserContextOptions, Page } from 'playwright-core';
import { sharedChromium } from './chromium.ts';
import { waitFor } from './wait-for.ts';
import { sceneBuilder, sceneServerCommand } from './index.ts';
import { type CellLike, cellWidth, isPhoneCell } from './visual-cells.ts';

/** How long the scene may take to build or start, the first time. */
const START_BUDGET_MS = 180_000;

export interface VisualSceneOptions {
  /** The scene entry. Relative paths resolve against `from`; the real-app server needs it absolute-resolvable the same way. */
  readonly entry: string;
  /** The folder a relative `entry` is read from: pass `import.meta.dir`. Defaults to the working directory. */
  readonly from?: string;
  /** `FY_<shots>_SHOTS_DIR` keeps screenshots there when set; the name without `FY_` and `_SHOTS_DIR`. */
  readonly shots?: string;
  /** Serve the app's real routes through the scene server (Vite) instead of one built bundle. */
  readonly server?: boolean;
  /** Context options every cell gets (locale, timezone, reduced motion). A cell's own viewport and scheme win. */
  readonly context?: BrowserContextOptions;
}

/** What a cell callback receives besides its page. */
export interface VisualRun {
  readonly origin: string;
  /** Every uncaught page error of this page so far. */
  readonly errors: readonly string[];
  /** `page.goto(origin + path)`. */
  readonly goto: (path: string) => Promise<void>;
  /** Writes `<shotsDir>/<name>.png` when `FY_<shots>_SHOTS_DIR` is set; does nothing otherwise. */
  readonly shot: (page: Page, name: string, options?: { readonly fullPage?: boolean }) => Promise<void>;
}

/** One page kept open for a whole `describe`, opened on first use and closed by the helper after the block. */
export interface LivePage {
  readonly get: () => Promise<{ readonly page: Page; readonly run: VisualRun }>;
}

export interface VisualScene {
  /** A fresh context and page for the cell, closed even when `body` throws. */
  readonly open: <Result>(
    cell: CellLike,
    body: (page: Page, run: VisualRun) => Promise<Result>,
    options?: { readonly context?: BrowserContextOptions },
  ) => Promise<Result>;
  /** One page for a whole describe block: call it in the block, read it with `.get()`; its context closes after the block. */
  readonly page: (cell: CellLike, options?: { readonly context?: BrowserContextOptions }) => LivePage;
  /** The scene's own origin, once it has started. */
  readonly origin: () => string;
}

const contextFor = (cell: CellLike, extra: BrowserContextOptions | undefined): BrowserContextOptions => {
  const width = cellWidth(cell) ?? 1_280;
  const phone = isPhoneCell(cell);
  const dark = (cell.scheme ?? cell.mode) === 'dark';
  const height = (cell as { readonly height?: number }).height ?? (phone ? 844 : 800);
  return {
    viewport: { width, height },
    colorScheme: dark ? 'dark' : 'light',
    deviceScaleFactor: phone ? 2 : 1,
    hasTouch: phone,
    isMobile: phone,
    ...extra,
  };
};

const pageHtml = (css: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;

/**
 * AT MOST ONE real-app scene server per test process, shared by every file that draws the same entry. Starting it (Vite, then
 * compiling every module the entry reaches) costs ~25 s, so the files of one shard that draw the same entry pay it once. But the
 * server holds 1.9-3.4 GB (`serve-scene.ts`) and a CI job was killed (exit 137) with six shards on 16 GB: a file that asks for
 * ANOTHER entry stops the old server first, and the last one stops when the process exits. Files run one after the other, so
 * nothing is using the old server by then. Group the files of one entry together (`ci-ten`) so the switch happens once.
 */
let live:
  | { readonly entry: string; readonly child: ReturnType<typeof Bun.spawn>; readonly origin: Promise<string> }
  | undefined;
let exitHook = false;
const sharedSceneServer = async (entry: string): Promise<string> => {
  if (live?.entry === entry) {
    try {
      return await live.origin;
    } catch {
      live = undefined;
    }
  }
  if (live !== undefined) {
    const old = live.child;
    live = undefined;
    old.kill();
    await old.exited;
  }
  const child = Bun.spawn(sceneServerCommand(entry), { stderr: 'inherit', stdout: 'pipe' });
  if (!exitHook) {
    exitHook = true;
    process.once('exit', () => live?.child.kill());
  }
  const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
  const origin = Promise.race([
    reader.read(),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('the scene server did not start')), START_BUDGET_MS - 30_000),
    ),
  ]).then(
    first =>
      (JSON.parse(new TextDecoder().decode(first.value).trim().split('\n')[0] as string) as { origin: string }).origin,
  );
  live = { entry, child, origin };
  origin.catch(() => {
    child.kill();
    if (live?.child === child) live = undefined;
  });
  return origin;
};

export function visualScene(options: VisualSceneOptions): VisualScene {
  const entry = resolve(options.from ?? process.cwd(), options.entry);
  const shotsDir = options.shots === undefined ? '' : (process.env[`FY_${options.shots}_SHOTS_DIR`] ?? '');
  let directory = '';
  let origin = '';
  let httpServer: ReturnType<typeof Bun.serve> | undefined;

  const buildBundle = async (): Promise<void> => {
    directory = await mkdtemp(join(tmpdir(), 'ferretry-visual-scene-'));
    const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', entry], {
      cwd: options.from ?? process.cwd(),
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
    const page = pageHtml(css);
    httpServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: request => {
        const path = new URL(request.url).pathname;
        if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
        if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
        return new Response('not here', { status: 404 });
      },
    });
    origin = httpServer.url.origin;
  };

  const startServer = async (): Promise<void> => {
    origin = await sharedSceneServer(entry);
  };

  beforeAll(async () => {
    await sharedChromium();
    await (options.server === true ? startServer() : buildBundle());
    if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
  }, START_BUDGET_MS);

  afterAll(async () => {
    httpServer?.stop(true);
    if (directory !== '') await rm(directory, { force: true, recursive: true });
  });

  /** A context that reaches only the scene's own origin, a page on it, and what the test needs to read about that page. */
  const openPage = async (
    cell: CellLike,
    extra: BrowserContextOptions | undefined,
  ): Promise<{ context: BrowserContext; page: Page; run: VisualRun }> => {
    const browser = await sharedChromium();
    const context = await browser.newContext(contextFor(cell, { ...options.context, ...extra }));
    try {
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      trackRequests(page);
      const run: VisualRun = {
        origin,
        errors,
        goto: async path => {
          await page.goto(`${origin}${path}`);
        },
        shot: async (target, name, shotOptions) => {
          if (shotsDir !== '') await target.screenshot({ path: join(shotsDir, `${name}.png`), ...shotOptions });
        },
      };
      return { context, page, run };
    } catch (error) {
      await context.close();
      throw error;
    }
  };

  return {
    origin: () => origin,
    open: async (cell, body, openOptions) => {
      const { context, page, run } = await openPage(cell, openOptions?.context);
      try {
        return await body(page, run);
      } catch (error) {
        if (run.errors.length > 0 && error instanceof Error)
          error.message = `${error.message}\npage errors:\n${run.errors.join('\n')}`;
        throw error;
      } finally {
        await context.close();
      }
    },
    page: (cell, pageOptions) => {
      let opened: ReturnType<typeof openPage> | undefined;
      afterAll(async () => {
        if (opened !== undefined) await (await opened.catch(() => undefined))?.context.close();
      });
      return {
        get: async () => {
          opened ??= openPage(cell, pageOptions?.context);
          const { page, run } = await opened;
          return { page, run };
        },
      };
    },
  };
}

/** What a page has asked its server for and not yet got back, and when it last heard from it. */
interface RequestTracker {
  readonly pending: Set<string>;
  last: number;
}
const trackers = new WeakMap<Page, RequestTracker>();
const trackRequests = (page: Page): RequestTracker => {
  const known = trackers.get(page);
  if (known !== undefined) return known;
  const tracker: RequestTracker = { pending: new Set(), last: Date.now() };
  const done = (url: string) => {
    tracker.pending.delete(url);
    tracker.last = Date.now();
  };
  page.on('request', request => {
    tracker.pending.add(request.url());
    tracker.last = Date.now();
  });
  page.on('requestfinished', request => done(request.url()));
  page.on('requestfailed', request => done(request.url()));
  trackers.set(page, tracker);
  return tracker;
};

export interface SettledOptions {
  /** The page IS the loading state under test (a test that judges a spinner on purpose): do not wait for loading marks to go. */
  readonly loading?: boolean;
  /** The safety net, in ms: a page that never settles throws naming what was still moving. Default 10 s. */
  readonly within?: number;
}

/**
 * Waits until the page has stopped changing by itself, and THROWS (naming what moved) when it never does, so a screen still
 * loading is never judged as if it had drawn. In order:
 *  1. no loading mark is left: `[data-loading]` (the app's page, background and bar loaders, visible or still gated by their delay)
 *     and `[aria-busy="true"]` (skipped by `{ loading: true }`);
 *  2. the DOM has had no change for 100 ms (an endless spinner's own churn does not count);
 *  3. fonts ready, every FINITE animation and transition run to its end (it is finished, not waited for, so a 30 s fade costs
 *     nothing), then two animation frames. An infinite animation is left running and never waited for.
 * Replaces the 1,500 ms sleeps, which also let data arrive.
 */
export async function settled(page: Page, options: SettledOptions = {}): Promise<void> {
  const tracker = trackRequests(page);
  const within = options.within ?? 10_000;
  /** The page's own requests (a lazy module, a stylesheet) are answered and none has come for 100 ms: a late chunk is content too. */
  const quietWire = () =>
    waitFor(
      () => (tracker.pending.size === 0 && Date.now() - tracker.last >= 100 ? true : undefined),
      "the page's requests to finish",
      {
        within,
        pollMs: 20,
        evidence: () => `still waiting for: ${[...tracker.pending].slice(0, 4).join(' | ')}`,
      },
    );
  await quietWire();
  await page.evaluate(
    async ({ loading, within }) => {
      const deadline = performance.now() + within;
      const frame = () => new Promise<void>(done => requestAnimationFrame(() => done()));
      const name = (element: Element): string =>
        `${element.tagName.toLowerCase()}${element.className && typeof element.className === 'string' ? `.${element.className.trim().split(/\s+/).slice(0, 2).join('.')}` : ''}${
          (element.textContent ?? '').trim()
            ? ` "${(element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)}"`
            : ''
        }`;
      /** Elements an endless animation moves, and the loaders: their own churn is not content arriving. */
      const noise = (): Element[] => [
        ...document.querySelectorAll('[data-loading], [role=progressbar]'),
        ...document
          .getAnimations()
          .filter(animation => animation.effect?.getComputedTiming().endTime === Number.POSITIVE_INFINITY)
          .flatMap(animation => {
            const target = (animation.effect as KeyframeEffect | null)?.target;
            return target === null || target === undefined ? [] : [target];
          }),
      ];
      let lastChange = performance.now();
      let lastTarget = 'nothing';
      const watcher = new MutationObserver(records => {
        const quiet = noise();
        for (const record of records) {
          const target = record.target instanceof Element ? record.target : record.target.parentElement;
          if (target !== null && quiet.some(item => item === target || item.contains(target))) continue;
          lastChange = performance.now();
          lastTarget = target === null ? 'the document' : name(target);
        }
      });
      watcher.observe(document, { attributes: true, characterData: true, childList: true, subtree: true });
      try {
        for (;;) {
          const marks = loading ? [] : [...document.querySelectorAll('[data-loading], [aria-busy="true"]')];
          const still = performance.now() - lastChange < 100;
          if (marks.length === 0 && !still) break;
          if (performance.now() > deadline)
            throw new Error(
              marks.length > 0
                ? `the page was still loading after ${String(within)} ms: ${marks.slice(0, 4).map(name).join(' | ')}`
                : `the page was still changing after ${String(within)} ms (last: ${lastTarget})`,
            );
          await frame();
        }
      } finally {
        watcher.disconnect();
      }
      await document.fonts.ready;
      for (let pass = 0; pass < 5; pass += 1) {
        const finite = document.getAnimations().filter(animation => {
          const end = animation.effect?.getComputedTiming().endTime;
          return typeof end === 'number' && Number.isFinite(end) && animation.playState !== 'finished';
        });
        if (finite.length === 0) break;
        for (const animation of finite) {
          try {
            animation.finish();
          } catch {
            // an animation that was cancelled meanwhile has nothing left to finish
          }
        }
        await frame();
      }
      await frame();
      await frame();
    },
    { loading: options.loading === true, within },
  );
  // What drew may itself have asked for more (a view mounts, then imports its parts): once more, so the last frame is the whole one.
  await quietWire();
}
