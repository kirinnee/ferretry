/**
 * The REAL `FyRenderBlock`, in real Chromium, at both required viewports.
 *
 * WHY THIS FILE EXISTS. The unit tier renders to a plain object tree or to
 * happy-dom, so it cannot see whether a stylesheet rule takes effect, whether the
 * hidden corner tools really are hidden and really appear, whether a touch target
 * clears 44px, or where focus goes. Those are exactly the claims the inline
 * presentation makes, so they are measured here.
 *
 * WHAT IS REAL HERE, AND WHAT IS NOT. Real: the shipped `FyRenderBlock` and
 * `FyRenderSandbox`, the generated shell and its hash-pinned CSP built by the real
 * builder, the two real library bundles, and the app's whole stylesheet graph
 * bundled from `src/styles/index.css`. The block sits inside an `.md` column, as it
 * does in a transcript, so the fallback code block wears the ordinary fence's
 * styling. Not real: the app shell — no daemon, no routing.
 *
 * THE STYLESHEET IS BUILT, NEVER READ FROM `dist/`. A test whose fidelity depends
 * on whether somebody ran `bun run build` first is not evidence.
 *
 * IT IS ALSO THE EVIDENCE DRIVER. Set `FY_RENDER_EVIDENCE_DIR` and every scene
 * writes a PNG and a `manifest.json` there, outside the repository.
 *
 * CHROMIUM ONLY, AND THAT IS A STATED LIMIT. Playwright's bundled WebKit is not
 * Safari; the real macOS `safaridriver` proof is a separate release gate.
 *
 * NOT CAPTURED HERE: a Lottie or `html` `lifetime` stop (minutes of wall-clock by
 * design; the presentation is unit-proven against the value the watchdog emits),
 * and an `%%{init}%%` directive being refused — measured, it is not refused, and
 * the `init-directive` scene asserts it compiles.
 */
import { afterAll, afterEach, beforeAll, describe, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import should from 'should';
import { PALETTES } from '@ferretry/app';
import { fakeTilePng } from '../../support/app/fake-tile.ts';
import { FY_RENDER_VISUAL_CASES } from './fixtures/fy-render-visual-cases.ts';
import { cells, sharedChromium } from '@ferretry/app/testing/browser';
import { fyRenderIntegrationFixture } from './support/fy-render-integration-fixture.ts';

/** Set to capture PNGs. Never inside the repository — the artifacts are not source. */
const evidenceDir = process.env.FY_RENDER_EVIDENCE_DIR ?? null;

/** The two viewports `docs/fy-render.md` makes layout claims about. */
const VIEWPORTS = [
  { height: 844, name: '390x844', width: 390 },
  { height: 900, name: '1440x900', width: 1_440 },
] as const;

/**
 * The default run draws ONE phone-light and ONE desktop-dark cell (every STATE below runs in both); the nightly grid
 * (FY_VISUAL_GRID=full) draws both viewports in both themes.
 */
const SAMPLE = cells(
  VIEWPORTS.flatMap(viewport =>
    (['light', 'dark'] as const).map(theme => ({ viewport, width: viewport.width, scheme: theme, theme })),
  ),
);
const SAMPLED_VIEWPORTS = VIEWPORTS.filter(viewport => SAMPLE.some(cell => cell.viewport === viewport));
const SAMPLED_THEMES = (['light', 'dark'] as const).filter(theme => SAMPLE.some(cell => cell.theme === theme));
const themesOf = (viewport: (typeof VIEWPORTS)[number]) =>
  SAMPLE.filter(cell => cell.viewport === viewport).map(cell => cell.theme);
const viewportsOf = (theme: 'light' | 'dark') => SAMPLE.filter(cell => cell.theme === theme).map(cell => cell.viewport);

/**
 * THE FIXTURES LIVE APART FROM THIS FILE, in `fixtures/fy-render-visual-cases.ts`,
 * because the browser scene needs the same strings and a fixture that differs
 * between the driver and the page is evidence of nothing. That module imports no
 * React and no DOM, so reading it here pulls no component graph into the test
 * runner — which is exactly what the fixture boundary below exists to prevent.
 *
 * Reading them here is not decoration: `openScene` checks the name it is given
 * against this map, so a renamed or mistyped fixture fails in the driver with a
 * sentence rather than as a blank page whose `throw` happened inside the scene.
 */
const caseNames = new Set(Object.keys(FY_RENDER_VISUAL_CASES));

/**
 * WHETHER THE LOTTIE BUNDLE IS SERVABLE, flipped per test.
 *
 * A `library`-class failure is provoked by withholding the bundle rather than by
 * a malformed animation, and that is a deliberate choice: a payload the grammar
 * admits and the player merely dislikes may fail by never announcing itself, in
 * which case the block sits in `preparing` until the 120-second watchdog and a
 * test waiting on the outcome would hang rather than fail. Withholding the bundle
 * exercises the real parent fetch, the real class and the real teardown, and it
 * resolves in milliseconds every time.
 */
let lottieLibraryServable = true;

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
/** Every scene's recorded facts, written next to the PNGs. */
const manifest: Record<string, unknown>[] = [];

let appCss = '';

beforeAll(async () => {
  /**
   * EVERY INPUT COMES FROM A CHILD PROCESS, and this file compiles nothing.
   *
   * It used to call `Bun.build` three times here — the shell generator, the app
   * stylesheet, and a scene entry it first WROTE into `.artifacts/`. That last one
   * traverses the real component graph, and two reviewers independently pinned it
   * as the operation that never returned when this file runs together with
   * `fy-render-sandbox.security.test.ts` — which is how `scripts/ci/test.sh int`
   * runs them, one Bun process for every integration file. It did not fail; it
   * wedged, asleep with no Chromium alive, consuming the job timeout.
   *
   * The loader spawns the builder instead. Everything below is read from a private
   * `mkdtemp` directory that was freshly built for this run: no `public/`, no
   * `dist/`, no repository scratch write, and nothing in this process that a
   * compiler can hang.
   */
  // THE BROWSER FIRST — see `support/chromium.ts` and the sibling file's identical
  // ordering. One memoised launch, reached the same way from both files.
  browser = await sharedChromium();

  const fixture = await fyRenderIntegrationFixture();
  const shell = fixture.shell;
  const mermaidBundle = fixture.mermaid;
  const lottieBundle = fixture.lottie;
  appCss = fixture.appCss;
  const app = fixture.appJs;

  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      const js = { 'content-type': 'text/javascript; charset=utf-8' };
      if (path === '/fy-render-sandbox.html')
        return new Response(shell, {
          headers: {
            // Exactly what `public/_headers` makes Cloudflare Pages send for this
            // path: the CONTENT policy travels in the document, and this header
            // carries only the two things a `<meta>` tag cannot express.
            'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
            'content-type': 'text/html; charset=utf-8',
          },
        });
      // A withheld bundle is a real deployment failure: the parent's `response.ok`
      // check is what turns it into the `library` class.
      const library = (body: string, servable: boolean): Response | Promise<Response> => {
        const answer = (): Response =>
          servable ? new Response(body, { headers: js }) : new Response('', { status: 404 });
        return answer();
      };
      if (path === '/fy-render-mermaid.js') return library(mermaidBundle, true);
      if (path === '/fy-render-lottie.js') return library(lottieBundle, lottieLibraryServable);
      if (path === '/app.js') return new Response(app, { headers: js });
      if (path === '/app.css') return new Response(appCss, { headers: { 'content-type': 'text/css; charset=utf-8' } });
      return new Response(
        `<!doctype html><html lang="en" data-theme="studio-dark"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<link rel="stylesheet" href="/app.css">
<style>
/* The app sets these on its shell root, which this page does not mount. Without
   them every piece of text renders with no colour, and a capture would look like
   a component bug rather than a missing harness. */
body { margin: 0; background: var(--surface-1, #0f1115); color: var(--fg); font-family: var(--font-ui, ui-sans-serif, system-ui, sans-serif); font-size: var(--text-md, 13.5px); }
.scene-pad { padding: 16px; max-width: 900px; margin: 0 auto; }
#before { margin-bottom: 8px; }
html[data-theme$="light"] body { background: #fafafa; color: #15171c; }
</style>
</head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
        { headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    },
  });
});

/**
 * THE SERVER'S KNOBS GO BACK, UNCONDITIONALLY, and a scene-local `finally` is not
 * enough to promise that.
 *
 * Every test that withholds the bundle assigns the flag and THEN awaits
 * `openScene`, so a rejection while launching a browser context skips the `finally`
 * that would have restored it — and the next scene silently gets a 404 renderer it
 * never asked for, failing for a reason that has nothing to do with its subject.
 * This line costs nothing and makes that class of contamination impossible.
 * The scene-local reset stays, because it restores the state mid-test rather than
 * only between tests.
 */
afterEach(() => {
  lottieLibraryServable = true;
});

/**
 * THIS FILE'S SERVER GOES; THE BROWSER DOES NOT — see `support/chromium.ts`. It
 * belongs to the process, and closing it here would restore the relaunch that
 * wedges the combined run. Every scene closes its own context, which is where
 * isolation lives.
 */
afterAll(async () => {
  if (evidenceDir !== null) {
    await mkdir(evidenceDir, { recursive: true });
    await writeFile(resolve(evidenceDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  }
  await server?.stop(true);
});

interface Scene {
  readonly page: Page;
  readonly close: () => Promise<void>;
  /** Every request the page made to an origin other than this test's own server, in order. */
  readonly outside: string[];
  /** Captures a PNG when `FY_RENDER_EVIDENCE_DIR` is set, and records the facts. */
  readonly shot: (name: string, facts?: Record<string, unknown>) => Promise<void>;
}

const openScene = async (
  which: string,
  viewport: { readonly height: number; readonly name: string; readonly width: number },
  options: { reducedMotion?: 'reduce'; theme?: 'light' | 'dark'; themeName?: string } = {},
): Promise<Scene> => {
  if (!caseNames.has(which)) throw new Error(`no such fy-render fixture: ${which}`);
  const context = await browser.newContext({
    colorScheme: options.theme ?? 'dark',
    deviceScaleFactor: 2,
    reducedMotion: options.reducedMotion ?? 'no-preference',
    /**
     * A REAL PHONE CONTEXT AT THE PHONE VIEWPORT, which the first version of this
     * file did not have. Without `isMobile`/`hasTouch`, `(pointer: coarse)` is
     * false, `--target-floor` stays `0px`, and every action button measured 24px
     * high — so a test titled "thumb-sized at 390x844" asserted only that the
     * height was above zero. `harness/screenshot.ts` already defines this shape for
     * the same reason. At 1440x900 the fine-pointer context is the correct one.
     *
     * The user agent travels WITH `isMobile`, matching `harness/screenshot.ts`
     * exactly: `isMobile` alone leaves a desktop UA in place, and this repository
     * has already been bitten by phone captures that rendered the desktop journey.
     */
    ...(viewport.width <= 480
      ? {
          hasTouch: true,
          isMobile: true,
          userAgent:
            'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
        }
      : {}),
    viewport: { height: viewport.height, width: viewport.width },
  });
  const page = await context.newPage();
  // A map's tiles are the one remote load a block makes. They are answered here, never fetched: a test that
  // reached a real tile server would depend on the network and on that provider's goodwill.
  const outside: string[] = [];
  page.on('request', request => {
    if (!request.url().startsWith(server.url.origin) && !request.url().startsWith('data:')) outside.push(request.url());
  });
  await page.route('https://tile.openstreetmap.org/**', route =>
    route.fulfill({
      body: Buffer.from(fakeTilePng()),
      contentType: 'image/png',
      // The tile layer loads in anonymous CORS mode, so a fulfilled answer must carry the header the real
      // OSM does, or the browser refuses the tile as a failed CORS response.
      headers: { 'access-control-allow-origin': '*' },
    }),
  );
  const theme =
    options.themeName !== undefined
      ? `&theme=${options.themeName}`
      : options.theme === 'light'
        ? '&theme=studio-light'
        : '';
  await page.goto(`${server.url.origin}/?case=${which}${theme}`);
  await page.waitForSelector('[data-fy-render-type]');
  return {
    close: async () => await context.close(),
    outside,
    page,
    shot: async (name, facts = {}) => {
      manifest.push({ case: which, scene: name, viewport: viewport.name, ...facts });
      if (evidenceDir === null) return;
      await mkdir(evidenceDir, { recursive: true });
      await page.screenshot({ path: resolve(evidenceDir, `${viewport.name}-${name}.png`) });
    },
  };
};

/** Horizontal overflow of the document, which no viewport may have. */
const overflow = async (page: Page): Promise<number> =>
  await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** How many controls sit ON a picture: tool boxes that intersect their own figure's pan box. Always 0. */
const controlsOverPicture = async (page: Page): Promise<number> =>
  await page.evaluate(() => {
    let over = 0;
    for (const pan of document.querySelectorAll('.fy-render-pan')) {
      const picture = pan.getBoundingClientRect();
      for (const tool of pan.closest('figure')?.querySelectorAll('.fy-render-tool') ?? []) {
        const box = tool.getBoundingClientRect();
        const apart =
          box.right <= picture.left ||
          box.left >= picture.right ||
          box.bottom <= picture.top ||
          box.top >= picture.bottom;
        if (!apart) over += 1;
      }
    }
    return over;
  });

/** The corner tools' computed opacity — `0` until hover, focus or a long press. */
const toolsOpacity = async (page: Page): Promise<number> =>
  await page.evaluate(() => {
    const tools = document.querySelector('.fy-render-tools');
    return tools === null ? -1 : Number(getComputedStyle(tools).opacity);
  });

/**
 * Waits until the corner tools are fully visible. A CONDITION, not a sleep: the tools fade in over 120 ms
 * and the reading below it is "fully shown", so the moment the computed opacity is 1 is exactly when it
 * may be read.
 */
const waitForToolsShown = async (page: Page): Promise<void> => {
  await page.waitForFunction(
    () => {
      const tools = document.querySelector('.fy-render-tools');
      return tools !== null && Number(getComputedStyle(tools).opacity) === 1;
    },
    undefined,
    { timeout: 40_000 },
  );
};

/**
 * A pause that exists ONLY so a PNG shows the settled picture (a finished animation, a faded-in tooltip).
 * No assertion reads what it waits for, so without an evidence directory there is nothing to wait for.
 */
const forCapture = async (page: Page, milliseconds: number): Promise<void> => {
  if (evidenceDir !== null) await page.waitForTimeout(milliseconds);
};

/**
 * Waits until the chart canvas has stopped changing: six animation frames in a row with identical pixels.
 * Chart.js repaints every frame while its 420 ms draw animation runs, so identical frames mean it ended.
 */
const waitForCanvasSettled = async (page: Page): Promise<void> => {
  await page.evaluate(
    async () =>
      await new Promise<void>(resolve => {
        const canvas = document.querySelector('.fy-render-chart canvas') as HTMLCanvasElement;
        const context = canvas.getContext('2d') as CanvasRenderingContext2D;
        const fingerprint = (): number => {
          const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
          let sum = 0;
          for (let index = 0; index < data.length; index += 7) sum = (sum * 31 + (data[index] ?? 0)) % 2_147_483_647;
          return sum;
        };
        let last = fingerprint();
        let same = 0;
        const tick = (): void => {
          const now = fingerprint();
          same = now === last ? same + 1 : 0;
          last = now;
          if (same >= 6) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
};

const waitForMermaidDiagram = async (page: Page): Promise<void> => {
  const terminal = await page.waitForFunction(
    () => {
      const picture = document.querySelector<HTMLImageElement>('img[data-fy-render-diagram="true"]');
      if (picture !== null && picture.complete) return { kind: 'diagram' };
      const failed = document.querySelector('[data-fy-render-failure]');
      return failed === null ? null : { kind: 'failed', why: failed.getAttribute('data-fy-render-failure') };
    },
    { timeout: 40_000 },
  );
  const outcome = (await terminal.jsonValue()) as { readonly kind: string; readonly why?: string };
  if (outcome.kind === 'failed') throw new Error(`Mermaid fell back instead of drawing: ${outcome.why}`);
};

describe('fy-render component evidence — the served stylesheet', () => {
  test('should serve the app’s own stylesheet with the fy-render rules intact', () => {
    // Assert — the graph really is the app's, and the dynamic units survived bundling.
    should(appCss).containEql('.fy-render-tools');
    should(appCss).containEql('--target-floor');
    should(appCss).containEql('60dvh');
    should(appCss).not.containEql('max-height:60vh');
    should(appCss).not.containEql('max-height: 60vh');

    // Scoped to the rule: the library frame takes no pointer, so focus can never
    // rest in a separate document and swallow Escape.
    const frameRule = /\.fy-render-frame\s*\{[^}]*\}/u.exec(appCss)?.[0] ?? '';
    should(frameRule.replaceAll(' ', '')).containEql('pointer-events:none');
    // And the tools start invisible.
    const toolsRule = /\.fy-render-tools\s*\{[^}]*\}/u.exec(appCss)?.[0] ?? '';
    should(toolsRule.replaceAll(' ', '')).containEql('opacity:0');
  });
});

describe('fy-render component evidence — Mermaid', () => {
  for (const viewport of SAMPLED_VIEWPORTS) {
    for (const theme of themesOf(viewport)) {
      const tag = theme === 'dark' ? '-dark' : '';
      test(`should draw a diagram by itself, inline, with no chrome at ${viewport.name} in ${theme}`, async () => {
        // Arrange
        const scene = await openScene('mermaid', viewport, { theme });
        const { page, shot } = scene;

        try {
          // Assert — nothing to press: it renders, and the frame that compiled it is gone.
          should(await page.getByRole('button', { name: /Render/ }).count()).equal(0);
          await waitForMermaidDiagram(page);
          const diagram = await page.locator('img[data-fy-render-diagram="true"]').boundingBox();
          await shot(`mermaid-01-inline${tag}`, { diagramBox: diagram, overflow: await overflow(page) });
          should(await page.locator('iframe').count()).equal(0);
          should(await page.locator('figcaption').count()).equal(0);
          should(await page.locator('[role="status"]').count()).equal(0);
          should(await page.locator('img[data-fy-render-diagram="true"]').getAttribute('alt')).equal(
            'How an fy-render block reaches the reader',
          );
          should(await overflow(page)).equal(0);
          should(diagram?.width ?? 0).be.above(0);
          // The picture may be wider than the column (it pans in its own box); the BOX never is.
          const scrollBox = await page.locator('.fy-render-viewport').first().boundingBox();
          should(scrollBox?.width ?? 0).be.belowOrEqual(viewport.width);
          // No surface, no border: the figure paints nothing of its own.
          const figure = await page.evaluate(() => {
            const element = document.querySelector('figure.fy-render');
            return element === null
              ? null
              : {
                  background: getComputedStyle(element).backgroundColor,
                  border: getComputedStyle(element).borderTopWidth,
                };
          });
          should(figure).eql({ background: 'rgba(0, 0, 0, 0)', border: '0px' });

          // Assert — the tools are there but invisible until asked for.
          should(await toolsOpacity(page)).equal(0);
          if (viewport.width > 480) {
            await page.locator('figure.fy-render').hover();
          } else {
            // A long press on touch: a press held still.
            await page.locator('figure.fy-render').dispatchEvent('pointerdown', { pointerType: 'touch' });
          }
          await waitForToolsShown(page);
          should(await toolsOpacity(page)).equal(1);
          should(await controlsOverPicture(page)).equal(0);
          await shot(`mermaid-02-tools${tag}`, { tools: await page.locator('.fy-render-tool').count() });

          // Act / Assert — Source, then Fullscreen and Exit.
          await page.getByRole('button', { name: 'Mermaid source' }).click();
          await page.waitForSelector('[data-fy-render-source="true"]');
          await shot(`mermaid-03-source${tag}`, { overflow: await overflow(page) });
          should(await overflow(page)).equal(0);
          await page.getByRole('button', { name: 'Mermaid source' }).click();
          await page.getByRole('button', { name: 'Fullscreen' }).click();
          await page.waitForSelector('[role="dialog"]');
          await forCapture(page, 200);
          should(await controlsOverPicture(page)).equal(0);
          await shot(`mermaid-04-fullscreen${tag}`, { overflow: await overflow(page) });
          should(await overflow(page)).equal(0);
          await page.getByRole('button', { name: 'Exit fullscreen' }).click();
          should(await page.locator('[role="dialog"]').count()).equal(0);
        } finally {
          await scene.close();
        }
      }, 120_000);
    }
  }

  test('should fall back to the ordinary code block, quietly, when Mermaid refuses the source', async () => {
    // Arrange
    const scene = await openScene('mermaid-failure', VIEWPORTS[0]);
    const { page, shot } = scene;

    try {
      // Act
      await page.waitForSelector('[data-fy-render-failure="render"]', { timeout: 40_000 });

      // Assert — the source as a fence, no sentence in the app's voice, the parse
      // dump kept as a title for whoever is debugging.
      should(await page.locator('[data-fy-render-error="true"] pre').count()).equal(1);
      should(await page.locator('[role="status"]').count()).equal(0);
      should(await page.locator('[data-fy-render-error="true"]').getAttribute('title')).containEql('Parse error');
      // Bytes Mermaid refused would only be refused again, so there is no retry.
      should(await page.getByRole('button', { name: /Try rendering again/ }).count()).equal(0);
      await shot('mermaid-05-fallback', { overflow: await overflow(page) });
      should(await overflow(page)).equal(0);
    } finally {
      await scene.close();
    }
  }, 120_000);

  test('should compile an init-directive diagram rather than refuse it', async () => {
    // Arrange — measured against the shipped config, the directive does not defeat
    // `htmlLabels: false`, so the parent's `<foreignObject>` refusal is a fail-closed
    // guard against a future Mermaid release and no reader sees it.
    const scene = await openScene('init-directive', VIEWPORTS[1]);
    const { page } = scene;

    try {
      // Act
      await waitForMermaidDiagram(page);

      // Assert
      const src = await page.locator('img[data-fy-render-diagram="true"]').getAttribute('src');
      should(decodeURIComponent((src ?? '').replace('data:image/svg+xml,', ''))).not.containEql('foreignObject');
    } finally {
      await scene.close();
    }
  }, 120_000);
});

describe('fy-render component evidence — Lottie', () => {
  test('should play by itself in an unreachable frame, and pause from its tool without a remount', async () => {
    // Arrange
    const scene = await openScene('lottie', VIEWPORTS[1]);
    const { page, shot } = scene;

    try {
      await page.waitForSelector('[data-fy-render-playing="true"]', { state: 'attached', timeout: 40_000 });
      await forCapture(page, 900);
      const frame = await page.locator('iframe[data-fy-render-frame="lottie"]').boundingBox();
      await shot('lottie-01-playing', { frameBox: frame, overflow: await overflow(page) });
      should(await overflow(page)).equal(0);
      should(frame?.height ?? 0).be.above(0);
      should(frame?.height ?? 0).be.belowOrEqual(Math.min(900 * 0.6, 720) + 1);

      // Assert — THE FRAME IS UNREACHABLE: a click on it does not put focus in it.
      should(await page.locator('iframe[data-fy-render-frame="lottie"]').getAttribute('tabindex')).equal('-1');
      await page.mouse.click((frame?.x ?? 0) + (frame?.width ?? 0) / 2, (frame?.y ?? 0) + (frame?.height ?? 0) / 2);
      should(await page.evaluate(() => document.activeElement?.tagName)).not.equal('IFRAME');

      // Act — pause from the corner tool.
      const before = await page.locator('iframe[data-fy-render-frame="lottie"]').getAttribute('src');
      await page.locator('figure.fy-render').hover();
      await page.getByRole('button', { name: 'Pause animation' }).click();
      await page.waitForSelector('[data-fy-render-playing="false"]', { state: 'attached', timeout: 40_000 });

      // Assert — a port command, never a remount; and the tools stay up while paused.
      should(await page.locator('[data-fy-render-playing="false"]').count()).equal(1);
      should(await page.locator('iframe[data-fy-render-frame="lottie"]').getAttribute('src')).equal(before);
      await page.mouse.move(0, 0);
      // A NEGATIVE proof: the tools must NOT fade out once the pointer leaves. Reading at once would pass
      // before a fade could begin, so the fade's own 120 ms (plus a frame of margin) is waited out.
      await page.waitForTimeout(200);
      should(await toolsOpacity(page)).equal(1);
      await shot('lottie-02-paused', { playing: 'false' });
    } finally {
      await scene.close();
    }
  }, 120_000);

  test('should start paused under a reduce preference, with Play visible', async () => {
    // Arrange
    const scene = await openScene('lottie', VIEWPORTS[0], { reducedMotion: 'reduce' });
    const { page, shot } = scene;

    try {
      // Act
      await page.waitForSelector('[data-fy-render-playing]', { state: 'attached', timeout: 40_000 });
      await waitForToolsShown(page);

      // Assert — Play is not behind a hover the reader may not have.
      should(await page.locator('[data-fy-render-playing="false"]').count()).equal(1);
      should(await page.getByRole('button', { name: 'Play animation' }).count()).equal(1);
      should(await toolsOpacity(page)).equal(1);
      await shot('lottie-03-reduced-motion', { reducedMotion: 'reduce' });
    } finally {
      await scene.close();
    }
  }, 120_000);

  test('should fall back to a code block that scrolls inside itself when the renderer is missing', async () => {
    // Arrange — the `library` class: the parent's own fetch fails.
    lottieLibraryServable = false;
    const scene = await openScene('lottie', VIEWPORTS[0]);
    const { page, shot } = scene;

    try {
      // Act
      await page.waitForSelector('[data-fy-render-failure="library"]', { timeout: 40_000 });

      // Assert — a Lottie source is one enormous line, and it must be reachable
      // rather than clipped: the fence is its own scrollport and the page never
      // scrolls sideways.
      should(await page.locator('iframe').count()).equal(0);
      const pre = await page.evaluate(() => {
        const element = document.querySelector('[data-fy-render-error="true"] pre');
        return element === null
          ? null
          : {
              clientWidth: element.clientWidth,
              overflowX: getComputedStyle(element).overflowX,
              scrollWidth: element.scrollWidth,
            };
      });
      should(pre?.overflowX).equal('auto');
      should(pre?.scrollWidth ?? 0).be.above(pre?.clientWidth ?? 0);
      await shot('lottie-04-fallback', { overflow: await overflow(page), pre });
      should(await overflow(page)).equal(0);

      // Act — the renderer comes back, and the reader retries.
      lottieLibraryServable = true;
      await page.getByRole('button', { name: /Try rendering again/ }).click();

      // Assert
      await page.waitForSelector('iframe[data-fy-render-frame="lottie"]', { timeout: 40_000 });
      should(await page.locator('[data-fy-render-error="true"]').count()).equal(0);
    } finally {
      lottieLibraryServable = true;
      await scene.close();
    }
  }, 120_000);
});

describe('fy-render component evidence — layout and focus', () => {
  for (const viewport of VIEWPORTS) {
    test(`should keep the tools inside the picture and thumb-sized on touch at ${viewport.name}`, async () => {
      // Arrange
      const scene = await openScene('mermaid', viewport);
      const { page, shot } = scene;

      try {
        await waitForMermaidDiagram(page);
        const coarse = viewport.width <= 480;
        should(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).equal(coarse);

        // Assert — 44px on a coarse pointer, small on a fine one, and inside the stage.
        const stage = await page.locator('.fy-render-stage').boundingBox();
        const toolbar = page.locator('.fy-render-tools .fy-render-tool');
        const zoom = page.locator('.fy-render-zoom .fy-render-tool');
        should(await toolbar.count()).equal(2);
        should(await zoom.count()).equal(3);
        const boxes = [];
        for (const buttons of [toolbar, zoom]) {
          for (let index = 0; index < (await buttons.count()); index += 1) {
            const box = await buttons.nth(index).boundingBox();
            boxes.push(box);
            if (coarse) should(box?.height ?? 0).be.aboveOrEqual(44);
            else should(box?.height ?? 0).be.below(44);
            should((box?.x ?? 0) + (box?.width ?? 0)).be.belowOrEqual((stage?.x ?? 0) + (stage?.width ?? 0) + 1);
            should(box?.y ?? 0).be.aboveOrEqual(stage?.y ?? 0);
          }
        }
        should(await controlsOverPicture(page)).equal(0);
        await shot('layout-01-tools', { boxes, coarse, overflow: await overflow(page), stage });
        should(await overflow(page)).equal(0);
      } finally {
        await scene.close();
      }
    }, 120_000);
  }

  test('should show a hidden tool the moment it takes keyboard focus, and return focus to it', async () => {
    // Arrange
    const scene = await openScene('mermaid', VIEWPORTS[1]);
    const { page, shot } = scene;

    try {
      await waitForMermaidDiagram(page);
      const trigger = page.getByRole('button', { name: 'Fullscreen' });

      // Act — the keyboard reaches a tool nobody hovered.
      await trigger.focus();
      await waitForToolsShown(page);

      // Assert — visible on focus, not only on hover.
      should(await toolsOpacity(page)).equal(1);

      // Act — open, then Escape.
      await trigger.press('Enter');
      await page.waitForSelector('[role="dialog"]');
      await page.keyboard.press('Escape');
      await page.waitForSelector('[role="dialog"]', { state: 'detached' });
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Fullscreen');

      // Assert — back on the trigger.
      should(await page.locator('[role="dialog"]').count()).equal(0);
      should(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).equal('Fullscreen');
      await shot('focus-01-restored', { overflow: await overflow(page) });
    } finally {
      await scene.close();
    }
  }, 120_000);
});

describe('fy-render component evidence — Map', () => {
  for (const theme of SAMPLED_THEMES) {
    for (const viewport of viewportsOf(theme)) {
      test(`should draw an interactive map with markers and a route, ${theme}, at ${viewport.name}`, async () => {
        // Arrange
        const scene = await openScene('map', viewport, { theme });
        const { outside, page, shot } = scene;

        try {
          // Act — nothing to press: the map is near the viewport, so it draws by itself.
          await page.waitForSelector('[data-fy-render-map="drawn"]', { timeout: 40_000 });
          await page.waitForSelector('img.leaflet-tile-loaded');
          await forCapture(page, 500);

          // Assert — pins, one route, loaded tiles, and the reader's mode.
          should(await page.locator('.fy-map-pin').count()).equal(3);
          should(await page.locator('.leaflet-overlay-pane path').count()).equal(1);
          should(await page.locator('[data-fy-render-map]').getAttribute('data-fy-render-map-mode')).equal(theme);
          const filter = await page.evaluate(
            () => getComputedStyle(document.querySelector('.leaflet-tile-pane') as Element).filter,
          );
          should(filter === 'none').equal(theme === 'light');
          const box = await page.locator('.fy-render-map').boundingBox();
          should(box?.height ?? 0).be.above(180);
          should(box?.width ?? 0).be.belowOrEqual(viewport.width);
          should(await overflow(page)).equal(0);
          // The tile host is the only origin the page reached, and only ever for tiles.
          should(outside.length).be.above(0);
          should(outside.every(url => url.startsWith('https://tile.openstreetmap.org/'))).be.true();
          should(await page.locator('iframe').count()).equal(0);
          await shot(`map-01-${theme}`, { overflow: await overflow(page), tiles: outside.length });
        } finally {
          await scene.close();
        }
      }, 120_000);
    }
  }

  test('should open a popup on a tap and zoom from its own buttons', async () => {
    // Arrange
    const scene = await openScene('map', VIEWPORTS[1], { theme: 'light' });
    const { page, shot } = scene;

    try {
      await page.waitForSelector('[data-fy-render-map="drawn"]', { timeout: 40_000 });
      await page.waitForSelector('img.leaflet-tile-loaded');
      const zoomOf = async (): Promise<number> =>
        await page.evaluate(() => {
          const tile = document.querySelector<HTMLImageElement>('img.leaflet-tile');
          return Number(tile?.src.split('/').at(-3));
        });
      const before = await zoomOf();

      // Act — tap a pin that has a popup.
      await page.locator('.fy-map-pin').first().click();
      await page.waitForSelector('.fy-map-popup');
      await forCapture(page, 500);
      await shot('map-02-popup');

      // Assert — the popup is text in the page, and Zoom in asks for closer tiles.
      should(await page.locator('.fy-map-popup-title').first().textContent()).equal('Big Ben');
      await page.getByRole('button', { name: 'Zoom in' }).click();
      await page.waitForFunction(
        previous =>
          Number(document.querySelector<HTMLImageElement>('img.leaflet-tile')?.src.split('/').at(-3)) > previous,
        before,
      );
      should(await zoomOf()).be.above(before);

      // Act / Assert — Fullscreen gives the map the whole window and Exit returns it.
      await page.getByRole('button', { name: 'Fullscreen' }).click();
      await page.waitForSelector('[role="dialog"] .leaflet-container');
      await forCapture(page, 400);
      should(await page.locator('[role="dialog"] .leaflet-container').count()).equal(1);
      should(await overflow(page)).equal(0);
      await shot('map-03-fullscreen');
      await page.getByRole('button', { name: 'Exit fullscreen' }).click();
      should(await page.locator('[role="dialog"]').count()).equal(0);
    } finally {
      await scene.close();
    }
  }, 120_000);
});

/**
 * A theme token as the page resolves it, the way `fy-render-theme.ts` does: painted on one pixel of a
 * canvas and read back, so the test compares against the browser's own answer rather than a copy of
 * `themes.css`.
 */
const resolvedToken = async (page: Page, token: string): Promise<string> =>
  await page.evaluate(name => {
    const raw = getComputedStyle(document.querySelector('figure.fy-render') ?? document.documentElement)
      .getPropertyValue(`--${name}`)
      .trim();
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d') as CanvasRenderingContext2D;
    context.fillStyle = raw;
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
    return `#${[r, g, b].map(value => value.toString(16).padStart(2, '0')).join('')}`;
  }, token);

/**
 * Switches the scene's look the way the real shell does: the three root axes (`data-style`, `data-palette`, `data-mode`),
 * through the scene's own `fySetLook` (`fixtures/fy-render-visual-scene.tsx`). `<palette>-<light|dark>`.
 */
const setLook = async (page: Page, name: string): Promise<void> => {
  await page.evaluate(look => (window as unknown as { fySetLook: (name: string) => void }).fySetLook(look), name);
};

/** How many of the chart canvas's pixels are exactly this colour: proof the theme is what painted it. */
const pixelsOf = async (page: Page, hex: string): Promise<number> =>
  await page.evaluate(colour => {
    const canvas = document.querySelector('.fy-render-chart canvas') as HTMLCanvasElement;
    const data = (canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(
      0,
      0,
      canvas.width,
      canvas.height,
    ).data;
    const [r, g, b] = [1, 3, 5].map(at => Number.parseInt(colour.slice(at, at + 2), 16));
    let count = 0;
    for (let index = 0; index < data.length; index += 4)
      if (data[index] === r && data[index + 1] === g && data[index + 2] === b && data[index + 3] === 255) count += 1;
    return count;
  }, hex);

/**
 * The chart is drawn. `drawn` additionally waits out the 420 ms draw animation: a pixel reading or a
 * capture before it ends sees half-grown bars. A test that reads only text, geometry or state does not
 * need the animation over, so it does not pay for it.
 */
const waitForChart = async (page: Page, drawn = false): Promise<void> => {
  await page.waitForSelector('[data-fy-render-chart="drawn"]', { timeout: 40_000 });
  if (drawn || evidenceDir !== null) await waitForCanvasSettled(page);
};

describe('fy-render component evidence — Chart', () => {
  for (const theme of SAMPLED_THEMES) {
    for (const viewport of viewportsOf(theme)) {
      test(`should draw a stacked bar chart in the theme’s own colours, ${theme}, at ${viewport.name}`, async () => {
        // Arrange
        const scene = await openScene('chart-bar', viewport, { theme });
        const { outside, page, shot } = scene;

        try {
          // Act — nothing to press: it is near, so it draws by itself.
          await waitForChart(page, true);

          // Assert — painted by the theme: the first series is the first palette slot, the muted series the
          // muted token, both found as exact pixels on the canvas.
          const first = await resolvedToken(page, 'viz-1');
          const muted = await resolvedToken(page, 'muted');
          should(await pixelsOf(page, first)).be.above(200);
          should(await pixelsOf(page, muted)).be.above(50);
          // In the page, not a frame; nothing fetched from anywhere; no sideways scroll.
          should(await page.locator('iframe').count()).equal(0);
          should(outside).eql([]);
          should(await overflow(page)).equal(0);
          const box = await page.locator('.fy-render-chart-plot').boundingBox();
          should(box?.width ?? 0).be.belowOrEqual(viewport.width);
          should(box?.height ?? 0).be.aboveOrEqual(200);
          // Named for a screen reader, with the numbers behind it.
          should(await page.locator('canvas[role="img"]').getAttribute('aria-label')).equal(
            'Chart: Warden spend per day, by kind of work',
          );
          should(await page.locator('.fy-render-chart-data tbody tr').count()).equal(7);
          // ...and that table is clipped to nothing: a transcript's `.md table` must not paint it over the canvas.
          const table = await page.locator('.fy-render-chart-data').boundingBox();
          should(table?.width ?? 99).be.belowOrEqual(1);
          // Nor give the legend list bullets.
          should(
            await page.evaluate(
              () => getComputedStyle(document.querySelector('.fy-render-chart-legend') as Element).listStyleType,
            ),
          ).equal('none');
          should(await page.locator('.fy-render-chart-title').textContent()).equal('Warden spend');
          await shot(`chart-01-bar-${theme}`, { first, muted, overflow: await overflow(page) });

          // Act — a tooltip, by hover or by tap.
          const plot = (await page.locator('.fy-render-chart-plot canvas').boundingBox()) as {
            x: number;
            y: number;
            width: number;
            height: number;
          };
          const at = { x: plot.x + plot.width * 0.62, y: plot.y + plot.height * 0.6 };
          if (viewport.width <= 480) await page.touchscreen.tap(at.x, at.y);
          else await page.mouse.move(at.x, at.y);
          await forCapture(page, 400);
          await shot(`chart-02-tooltip-${theme}`);

          // Act — the legend hides a series, and says so.
          const key = page.getByRole('button', { name: 'Reports' });
          await key.click();
          await forCapture(page, 600);

          // Assert
          should(await key.getAttribute('aria-pressed')).equal('false');
          await shot(`chart-03-legend-${theme}`);
        } finally {
          await scene.close();
        }
      }, 120_000);
    }
  }

  for (const theme of SAMPLED_THEMES) {
    for (const viewport of viewportsOf(theme)) {
      test(`should step through a frames chart with buttons and the keyboard, ${theme}, at ${viewport.name}`, async () => {
        // Arrange
        const scene = await openScene('chart-frames', viewport, { theme });
        const { page, shot } = scene;

        try {
          await waitForChart(page);
          const step = page.locator('output.fy-render-chart-step');
          should(await step.textContent()).equal('1 / 3 One worker');
          should(await page.getByRole('button', { name: 'Previous step' }).isDisabled()).be.true();
          await shot(`chart-04-frames-1-${theme}`, { overflow: await overflow(page) });
          should(await overflow(page)).equal(0);

          // Act — Next.
          await page.getByRole('button', { name: 'Next step' }).click();
          await forCapture(page, 700);

          // Assert — the frame's own title and series.
          should(await step.textContent()).equal('2 / 3 Four workers');
          should(await page.locator('.fy-render-chart-title').textContent()).equal('Queue depth, four workers');
          await shot(`chart-05-frames-2-${theme}`);

          // Act — the slider, from the keyboard.
          await page.getByRole('slider', { name: 'Step' }).focus();
          await page.keyboard.press('ArrowRight');
          await forCapture(page, 700);

          // Assert
          should(await step.textContent()).equal('3 / 3 Autoscaled');
          should(await page.getByRole('button', { name: 'Next step' }).isDisabled()).be.true();
          should(await page.locator('.fy-render-chart-data caption').textContent()).equal(
            'Data: Queue depth as workers are added — Autoscaled',
          );
          await shot(`chart-06-frames-3-${theme}`);
        } finally {
          await scene.close();
        }
      }, 120_000);
    }
  }

  test('should zoom a line chart with a dragged box on a mouse, and reset it', async () => {
    // Arrange
    const scene = await openScene('chart-frames', VIEWPORTS[1], { theme: 'light' });
    const { page, shot } = scene;

    try {
      await waitForChart(page);
      const plot = (await page.locator('.fy-render-chart-plot canvas').boundingBox()) as {
        x: number;
        y: number;
        width: number;
        height: number;
      };

      // Act — drag a box across the middle of the x axis.
      await page.mouse.move(plot.x + plot.width * 0.3, plot.y + plot.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(plot.x + plot.width * 0.65, plot.y + plot.height * 0.5, { steps: 8 });
      await page.mouse.up();
      const reset = page.getByRole('button', { name: 'Reset zoom' });
      await reset.waitFor({ state: 'attached', timeout: 40_000 });
      await forCapture(page, 600);

      // Assert — zoomed, with a way back.
      should(await reset.count()).equal(1);
      await shot('chart-07-zoomed');
      await reset.click();
      await reset.waitFor({ state: 'detached', timeout: 40_000 });
      should(await reset.count()).equal(0);
    } finally {
      await scene.close();
    }
  }, 120_000);

  test('should leave one finger to the page’s scroll on a phone, inline', async () => {
    // Arrange
    const scene = await openScene('chart-frames', VIEWPORTS[0], { theme: 'dark' });
    const { page } = scene;

    try {
      await waitForChart(page);

      // Assert — nothing bound a gesture to the canvas, so the browser keeps its own touch handling.
      const touchAction = await page.evaluate(
        () => getComputedStyle(document.querySelector('.fy-render-chart canvas') as Element).touchAction,
      );
      should(['auto', 'manipulation']).containEql(touchAction);
    } finally {
      await scene.close();
    }
  }, 120_000);

  for (const theme of themesOf(VIEWPORTS[1])) {
    test(`should draw a doughnut, a palette slice per label, ${theme}`, async () => {
      // Arrange
      const scene = await openScene('chart-doughnut', VIEWPORTS[1], { theme });
      const { page, shot } = scene;

      try {
        await waitForChart(page, true);

        // Assert — every slice is a palette slot, in order, and the legend names the slices.
        for (const slot of ['viz-1', 'viz-2', 'viz-3', 'viz-4'])
          should(await pixelsOf(page, await resolvedToken(page, slot))).be.above(100);
        should(await page.locator('.fy-render-chart-key').allTextContents()).eql([
          'Planning',
          'Implementation',
          'Review',
          'Chores',
        ]);
        await shot(`chart-08-doughnut-${theme}`);
      } finally {
        await scene.close();
      }
    }, 120_000);
  }

  test('should repaint in the new palette when the reader switches theme, on screen', async () => {
    // Arrange
    const scene = await openScene('chart-bar', VIEWPORTS[1], { themeName: 'studio-dark' });
    const { page, shot } = scene;

    try {
      await waitForChart(page, true);
      const before = await page.locator('[data-fy-render-chart]').getAttribute('data-fy-render-chart-palette');

      // Act — a different family in the same mode: "dark" alone would not notice.
      await setLook(page, 'mission-dark');
      await page.waitForFunction(
        previous =>
          document.querySelector('[data-fy-render-chart]')?.getAttribute('data-fy-render-chart-palette') !== previous,
        before,
      );
      await waitForCanvasSettled(page);

      // Assert
      should(await pixelsOf(page, await resolvedToken(page, 'viz-1'))).be.above(200);
      await shot('chart-09-repainted-mission-dark');
    } finally {
      await scene.close();
    }
  }, 120_000);

  test('should repaint when ONLY the style changes (the root’s data-theme does not), on screen', async () => {
    // Arrange
    const scene = await openScene('chart-bar', VIEWPORTS[1], { themeName: 'studio-dark' });
    const { page } = scene;

    try {
      await waitForChart(page, true);
      const before = await page.locator('[data-fy-render-chart]').getAttribute('data-fy-render-chart-palette');

      // Act — the real shell writes `data-style` on its own and leaves `data-theme` (the palette and the mode) alone: a
      // watcher of `data-theme` heard nothing. The corners and the face a chart is drawn with are the style's.
      await page.evaluate(() => document.documentElement.setAttribute('data-style', 'neo'));
      await page.waitForFunction(
        previous =>
          document.querySelector('[data-fy-render-chart]')?.getAttribute('data-fy-render-chart-palette') !== previous,
        before,
        { timeout: 2_000 },
      );
      await waitForCanvasSettled(page);

      // Assert
      should(await pixelsOf(page, await resolvedToken(page, 'viz-1'))).be.above(200);
    } finally {
      await scene.close();
    }
  }, 120_000);

  test('should repaint whole in the first frames after a switch, never blank and never growing back in', async () => {
    // Arrange
    const scene = await openScene('chart-bar', VIEWPORTS[1], { themeName: 'studio-dark' });
    const { page } = scene;

    try {
      await waitForChart(page, true);

      // Act — one switch of the palette, then one reading of the canvas per animation frame. A chart that is
      // remounted with its entrance animation is blank for its first frames and grows back over ~420 ms.
      const frames = await page.evaluate(async () => {
        const rgbOf = (): number[] => {
          const probe = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;
          probe.fillStyle = getComputedStyle(document.querySelector('figure.fy-render') as Element)
            .getPropertyValue('--viz-1')
            .trim();
          probe.fillRect(0, 0, 1, 1);
          return [...probe.getImageData(0, 0, 1, 1).data];
        };
        const count = (rgb: readonly number[]): number => {
          const canvas = document.querySelector('.fy-render-chart canvas') as HTMLCanvasElement;
          const { data } = (canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(
            0,
            0,
            canvas.width,
            canvas.height,
          );
          let pixels = 0;
          for (let at = 0; at < data.length; at += 4)
            if (data[at] === rgb[0] && data[at + 1] === rgb[1] && data[at + 2] === rgb[2] && data[at + 3] === 255)
              pixels += 1;
          return pixels;
        };
        const was = rgbOf();
        (window as unknown as { fySetLook: (name: string) => void }).fySetLook('mission-dark');
        const now = rgbOf();
        const read: { readonly now: number; readonly was: number }[] = [];
        for (let frame = 0; frame < 8; frame += 1) {
          await new Promise(resolve => requestAnimationFrame(resolve));
          read.push({ now: count(now), was: count(was) });
        }
        return { differs: was.join() !== now.join(), read };
      });
      await waitForCanvasSettled(page);
      const settled = frames.read[frames.read.length - 1]?.now ?? 0;

      // Assert — the two palettes differ in this slot, the new one is on the canvas in the FIRST frame after the
      // switch (it used to take four or five), drawn in full (not a sliver of its final size), with the old one gone,
      // and no frame is empty of both.
      should(frames.differs).be.true();
      const first = frames.read.findIndex(frame => frame.now > 0);
      should(first).equal(0);
      for (const [frame, { now, was }] of frames.read.entries()) {
        should(now + was).be.above(0, `frame ${frame} shows neither palette`);
        if (frame >= first) should(now).be.above(settled * 0.9, `frame ${frame} is still growing in`);
      }
    } finally {
      await scene.close();
    }
  }, 120_000);

  test('should fall back to its source, quietly, when the author tried to colour it', async () => {
    // Arrange
    const scene = await openScene('chart-painted', VIEWPORTS[0]);
    const { page, shot } = scene;

    try {
      // Act
      await page.waitForSelector('[data-fy-render-failure="render"]', { timeout: 40_000 });

      // Assert — the ordinary fence, the reason kept as a title, no canvas.
      should(await page.locator('[data-fy-render-error="true"] pre').count()).equal(1);
      should(await page.locator('[data-fy-render-error="true"]').getAttribute('title')).containEql('color');
      should(await page.locator('canvas').count()).equal(0);
      await shot('chart-10-fallback', { overflow: await overflow(page) });
    } finally {
      await scene.close();
    }
  }, 120_000);

  test('should keep every theme’s series colours apart, in every family and mode', async () => {
    // Arrange — every theme the reader can pick: each family in each mode, from the app's own list.
    const names = PALETTES.flatMap(palette => [`${palette.id}-light`, `${palette.id}-dark`]);
    // Twelve palettes (the r10 T1 three-axis catalog, `theme/catalog.ts` PALETTES; r11 T1 re-cut it) in two modes each:
    // the old 11-family list this guard was written against (22 names) is gone, and a literal still catches a palette
    // dropped from the list the reader picks from by accident.
    should(names.length).equal(24);
    const scene = await openScene('chart-bar', VIEWPORTS[1]);
    const { page } = scene;

    try {
      // Act
      const palettes = await page.evaluate(themes => {
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
        const rgb = (raw: string): number[] => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = raw;
          context.fillRect(0, 0, 1, 1);
          return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
        };
        return themes.map(name => {
          (window as unknown as { fySetLook: (name: string) => void }).fySetLook(name);
          const style = getComputedStyle(document.documentElement);
          return {
            colors: [1, 2, 3, 4, 5, 6, 7, 8].map(slot => rgb(style.getPropertyValue(`--viz-${slot}`).trim())),
            name,
          };
        });
      }, names);

      // Assert — no two of the first five slots are near-duplicates in any theme (RGB distance at least 60
      // of a possible 441), and no two of all eight closer than 30: what `themes.css` claims for the order.
      const near: string[] = [];
      for (const { name, colors } of palettes)
        for (let a = 0; a < colors.length; a += 1)
          for (let b = a + 1; b < colors.length; b += 1) {
            const distance = Math.hypot(...[0, 1, 2].map(at => (colors[a]?.[at] ?? 0) - (colors[b]?.[at] ?? 0)));
            if (distance < (a < 5 && b < 5 ? 60 : 30))
              near.push(`${name}: viz-${a + 1} ~ viz-${b + 1} (${Math.round(distance)})`);
          }
      manifest.push({ palettes, scene: 'chart-palette-distinctness' });
      should(near).eql([]);
    } finally {
      await scene.close();
    }
  }, 120_000);
});

describe('fy-render component evidence — Mermaid in the theme', () => {
  /** The compiled diagram's SVG text, decoded from the `<img>` it reached. */
  const diagramSvg = async (page: Page): Promise<string> =>
    decodeURIComponent(
      ((await page.locator('img[data-fy-render-diagram="true"]').getAttribute('src')) ?? '').replace(
        'data:image/svg+xml,',
        '',
      ),
    ).toLowerCase();

  for (const theme of SAMPLED_THEMES) {
    for (const viewport of viewportsOf(theme)) {
      test(`should paint a diagram from the app’s tokens, not Mermaid’s stock theme, ${theme}, at ${viewport.name}`, async () => {
        // Arrange
        const scene = await openScene('mermaid', viewport, { theme });
        const { page, shot } = scene;

        try {
          // Act
          await waitForMermaidDiagram(page);

          // Assert — the node fill, its border and the text are the theme's own.
          const svg = await diagramSvg(page);
          for (const token of ['accent-soft', 'accent', 'fg', 'muted'])
            should(svg).containEql(await resolvedToken(page, token));
          should(await overflow(page)).equal(0);
          await shot(`mermaid-06-themed-${theme}`);
        } finally {
          await scene.close();
        }
      }, 120_000);
    }
  }

  test('should redraw a diagram on screen when the palette changes within the same mode', async () => {
    // Arrange
    const scene = await openScene('mermaid', VIEWPORTS[1], { themeName: 'studio-dark' });
    const { page, shot } = scene;

    try {
      await waitForMermaidDiagram(page);
      const before = await diagramSvg(page);

      // Act — dark to dark: a cache keyed on light/dark alone would keep the old picture.
      await setLook(page, 'mission-dark');
      await page.waitForFunction(
        previous => {
          const src = document.querySelector('img[data-fy-render-diagram="true"]')?.getAttribute('src') ?? '';
          return decodeURIComponent(src.replace('data:image/svg+xml,', '')).toLowerCase() !== previous;
        },
        before,
        { timeout: 40_000 },
      );

      // Assert
      should(await diagramSvg(page)).containEql(await resolvedToken(page, 'accent-soft'));
      await shot('mermaid-07-repainted-mission-dark');
    } finally {
      await scene.close();
    }
  }, 120_000);

  for (const which of ['mermaid-theme-directive', 'mermaid-theme-frontmatter'])
    test(`should keep the app’s palette when a diagram asks for another (${which})`, async () => {
      // Arrange
      const scene = await openScene(which, VIEWPORTS[1], { theme: 'light' });
      const { page } = scene;

      try {
        // Act
        await waitForMermaidDiagram(page);

        // Assert — `theme`, `themeVariables` and `themeCSS` are secure keys: neither a directive nor front
        // matter reaches them.
        const svg = await diagramSvg(page);
        should(svg).not.containEql('#ff0000');
        should(svg).containEql(await resolvedToken(page, 'accent-soft'));
      } finally {
        await scene.close();
      }
    }, 120_000);
});

describe('fy-render component evidence — Mermaid on a phone', () => {
  /** What the browser really laid out for the diagram: the pan box, the picture in it, and the text size it shows. */
  const laidOut = async (page: Page) =>
    await page.evaluate(() => {
      const img = document.querySelector('img[data-fy-render-diagram="true"]') as HTMLImageElement;
      const pan = img.closest('.fy-render-pan') as HTMLElement;
      const src = decodeURIComponent(img.getAttribute('src')?.replace('data:image/svg+xml,', '') ?? '');
      const view = /viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)"/u.exec(src);
      const natural = { height: Number(view?.[2] ?? 0), width: Number(view?.[1] ?? 0) };
      const shown = img.getBoundingClientRect();
      const box = pan.getBoundingClientRect();
      const column = (pan.closest('.fy-render') as HTMLElement).getBoundingClientRect();
      return {
        box: { height: box.height, width: box.width },
        column: column.width,
        fit: pan.getAttribute('data-fy-render-fit'),
        inside:
          shown.left >= box.left - 1 &&
          shown.top >= box.top - 1 &&
          shown.right <= box.right + 1 &&
          shown.bottom <= box.bottom + 1,
        natural,
        pannable: pan.getAttribute('data-fy-render-pannable') === 'true',
        scale: Number(pan.getAttribute('data-fy-render-scale')),
        shown: { height: shown.height, width: shown.width },
        textPx: natural.width > 0 ? (shown.width / natural.width) * 16 : 0,
        windowHeight: window.innerHeight,
      };
    });

  for (const theme of SAMPLED_THEMES) {
    for (const viewport of viewportsOf(theme)) {
      test(`should draw a left-to-right flowchart whole or legible, ${theme}, at ${viewport.name}`, async () => {
        // Arrange
        const scene = await openScene('mermaid-lr', viewport, { theme });
        const { page, shot } = scene;

        try {
          // Act
          await waitForMermaidDiagram(page);
          const actual = await laidOut(page);
          await shot(`mermaid-08-left-to-right-${theme}`, { laidOut: actual, overflow: await overflow(page) });

          // Assert — the page never scrolls sideways, the box is never wider than the column nor taller than 60%
          // of the window, and either the whole picture is in view or its text is at the legible floor.
          should(await overflow(page)).equal(0);
          should(actual.box.width).be.belowOrEqual(actual.column + 1);
          should(actual.box.height).be.belowOrEqual(actual.windowHeight * 0.6 + 1);
          if (actual.fit === 'whole') should(actual.inside).be.true();
          else should(actual.textPx).be.aboveOrEqual(9.9);
          if (viewport.width <= 480) should(actual.natural.height).be.above(actual.natural.width);
          else should(actual.natural.width).be.above(actual.natural.height);
        } finally {
          await scene.close();
        }
      }, 120_000);
    }
  }

  test('should draw the other direction when a phone is turned sideways, and back', async () => {
    // Arrange
    const scene = await openScene('mermaid-lr', VIEWPORTS[0], { theme: 'dark' });
    const { page, shot } = scene;
    const drawnAs = async (wanted: 'tall' | 'wide'): Promise<void> => {
      await page.waitForFunction(
        want => {
          const img = document.querySelector('img[data-fy-render-diagram="true"]');
          const src = decodeURIComponent(img?.getAttribute('src')?.replace('data:image/svg+xml,', '') ?? '');
          const view = /viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)"/u.exec(src);
          if (view === null) return false;
          return Number(view[2]) > Number(view[1]) === (want === 'tall');
        },
        wanted,
        { timeout: 40_000 },
      );
    };

    try {
      await waitForMermaidDiagram(page);
      await drawnAs('tall');

      // Act — rotated to landscape, across the 520px line.
      await page.setViewportSize({ height: 390, width: 900 });
      await drawnAs('wide');
      await shot('mermaid-09-rotated-landscape', { overflow: await overflow(page) });
      should(await overflow(page)).equal(0);

      // Act — and back upright.
      await page.setViewportSize({ height: 844, width: 390 });
      await drawnAs('tall');

      // Assert — one picture throughout, never an empty frame in between.
      should(await page.locator('img[data-fy-render-diagram="true"]').count()).equal(1);
    } finally {
      await scene.close();
    }
  }, 120_000);
});

describe('fy-render component evidence — diagrams fit, zoom and pan', () => {
  const pan = (page: Page) => page.locator('.fy-render-pan').first();
  const measure = async (page: Page) =>
    await page.evaluate(() => {
      const box = (document.querySelector('.fy-render-pan') as HTMLElement).getBoundingClientRect();
      const img = document.querySelector('img[data-fy-render-diagram="true"]') as HTMLImageElement;
      const shown = img.getBoundingClientRect();
      return {
        box: { height: box.height, width: box.width },
        fit: (document.querySelector('.fy-render-pan') as HTMLElement).getAttribute('data-fy-render-fit'),
        inside:
          shown.left >= box.left - 1 &&
          shown.top >= box.top - 1 &&
          shown.right <= box.right + 1 &&
          shown.bottom <= box.bottom + 1,
        left: shown.left,
        boxCentre: box.left + box.width / 2,
        boxTop: box.top,
        centre: shown.left + shown.width / 2,
        fadeMask: getComputedStyle(document.querySelector('.fy-render-plane') as HTMLElement).maskImage,
        more: (document.querySelector('.fy-render-pan') as HTMLElement).getAttribute('data-fy-render-more'),
        scale: Number((document.querySelector('.fy-render-pan') as HTMLElement).getAttribute('data-fy-render-scale')),
        top: shown.top,
        windowHeight: window.innerHeight,
      };
    });
  /** Waits out the 140 ms resize ease, so a measurement reads the settled picture. */
  const settle = async (page: Page): Promise<void> => {
    await page.waitForFunction(
      () => document.getAnimations().filter(each => each.playState === 'running').length === 0,
      undefined,
      { timeout: 10_000 },
    );
  };

  for (const which of ['mermaid-tall', 'mermaid-wide'] as const) {
    for (const theme of SAMPLED_THEMES) {
      for (const viewport of viewportsOf(theme)) {
        test(`should fit, zoom, pan and go fullscreen: ${which}, ${theme}, at ${viewport.name}`, async () => {
          // Arrange
          const scene = await openScene(which, viewport, { theme });
          const { page, shot } = scene;

          try {
            await waitForMermaidDiagram(page);
            await settle(page);

            // Assert — at rest: the page does not scroll sideways, the box is at most 60% of the window, and the
            // picture is either wholly in the box or at the legible floor.
            const rest = await measure(page);
            should(await overflow(page)).equal(0);
            should(rest.box.height).be.belowOrEqual(rest.windowHeight * 0.6 + 1);
            if (rest.fit === 'whole') should(rest.inside).be.true();
            if (which === 'mermaid-wide' && rest.fit !== 'whole') {
              // A tree wider than the column starts on its root (top-middle), is as tall as its scaled picture,
              // and fades the sides that have more to drag to.
              should(Math.abs(rest.centre - rest.boxCentre)).be.belowOrEqual(2);
              should(rest.top).be.approximately(rest.boxTop, 1);
              should(rest.more).equal('left right');
              should(rest.fadeMask).not.equal('none');
            }
            await pan(page).hover();
            should(await controlsOverPicture(page)).equal(0);
            await shot(`${which}-1-rest-${theme}`, { rest });

            // Act — zoom in three steps with the labelled button.
            const zoomIn = page.getByRole('button', { name: 'Zoom in' }).first();
            for (let step = 0; step < 3; step += 1) await zoomIn.click();
            await settle(page);

            // Assert — bigger, the box did not move, and the page did not grow.
            const zoomed = await measure(page);
            should(zoomed.scale).be.above(rest.scale * 1.9);
            should(zoomed.box).deepEqual(rest.box);
            should(await overflow(page)).equal(0);
            should(await controlsOverPicture(page)).equal(0);
            await shot(`${which}-2-zoomed-${theme}`, { zoomed });

            // Act — drag the picture.
            const at = await pan(page).boundingBox();
            if (at === null) throw new Error('the pan box has no layout');
            await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
            await page.mouse.down();
            await page.mouse.move(at.x + at.width / 2 - 70, at.y + at.height / 2 - 70, { steps: 6 });
            await page.mouse.up();
            await settle(page);

            // Assert — it moved, and it is still inside its box's reach (never dragged away).
            const dragged = await measure(page);
            should(dragged.left !== zoomed.left || dragged.top !== zoomed.top).be.true();

            // Act — a plain wheel is the page's; Ctrl+wheel is the picture's.
            const plain = await page.evaluate(() => {
              const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 60 });
              (document.querySelector('.fy-render-pan') as HTMLElement).dispatchEvent(event);
              return event.defaultPrevented;
            });
            should(plain).be.false();
            const ctrl = await page.evaluate(() => {
              const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -60 });
              (document.querySelector('.fy-render-pan') as HTMLElement).dispatchEvent(event);
              return event.defaultPrevented;
            });
            should(ctrl).be.true();

            // Act — Reset returns to the resting view.
            await page.getByRole('button', { name: 'Reset zoom' }).first().click();
            await settle(page);
            should((await measure(page)).scale).be.approximately(rest.scale, 0.002);

            // Act — fullscreen.
            await page.getByRole('button', { name: 'Fullscreen' }).first().click();
            await page.waitForSelector('[data-fy-render-viewport="fullscreen"]');
            await settle(page);

            // Assert — the box is the window, not 60% of it, and the picture is whole inside it at rest.
            const full = await measure(page);
            await pan(page).hover();
            should(await controlsOverPicture(page)).equal(0);
            await shot(`${which}-3-fullscreen-${theme}`, { full });
            should(full.box.height).be.above(full.windowHeight * 0.7);

            should(full.inside).be.true();
            // Act — zoom in fullscreen, then leave.
            await page.getByRole('button', { name: 'Zoom in' }).first().click();
            await page.getByRole('button', { name: 'Zoom in' }).first().click();
            await settle(page);
            should(await controlsOverPicture(page)).equal(0);
            await shot(`${which}-4-fullscreen-zoomed-${theme}`);
            await page.getByRole('button', { name: 'Exit fullscreen' }).first().click();
            await page.waitForSelector('[data-fy-render-viewport="inline"]');
            await page.waitForFunction(
              expected =>
                Math.abs(
                  Number(document.querySelector('.fy-render-pan')?.getAttribute('data-fy-render-scale')) - expected,
                ) < 0.002,
              rest.scale,
              { timeout: 10_000 },
            );
            await settle(page);
            should((await measure(page)).scale).be.approximately(rest.scale, 0.002);
          } finally {
            await scene.close();
          }
        }, 180_000);
      }
    }
  }
});

describe('fy-render component evidence — a diagram never traps the scroll', () => {
  const pan = (page: Page) => page.locator('.fy-render-pan').first();

  /**
   * The app never scrolls its window (`html` and `body` are `overflow: hidden`): the transcript is a scrolling
   * element of its own. This scene does the same, with the block in a tall scroller and the diagram in the middle
   * of the window, so "the page scrolls" is measured on the element that really scrolls.
   */
  const placeInLongPage = async (page: Page): Promise<void> => {
    await page.evaluate(() => {
      const scroller = document.createElement('div');
      scroller.id = 'scene-scroller';
      scroller.style.cssText = 'position:fixed;inset:0;overflow-y:auto;';
      const root = document.getElementById('root') as HTMLElement;
      root.style.cssText = 'padding:1400px 0 3000px';
      root.before(scroller);
      scroller.append(root);
      const box = (document.querySelector('.fy-render-pan') as HTMLElement).getBoundingClientRect();
      scroller.scrollTop = box.top - (window.innerHeight - box.height) / 2;
    });
    await page.waitForFunction(() => (document.getElementById('scene-scroller')?.scrollTop ?? 0) > 100);
  };

  /**
   * Waits until a gesture has finished moving things: the scroller and the picture have not moved for 5 frames in a row
   * (a fling's momentum ends, a wheel's smooth scroll lands). A CONDITION, in place of the 400 ms the gestures used to sleep.
   */
  const gestureLanded = async (page: Page): Promise<void> => {
    await page.evaluate(
      async () =>
        await new Promise<void>(done => {
          const frame = (): string => {
            const picture = document.querySelector('img[data-fy-render-diagram="true"]')?.getBoundingClientRect();
            return `${document.getElementById('scene-scroller')?.scrollTop ?? 0}|${picture?.left ?? 0}|${picture?.top ?? 0}`;
          };
          let last = frame();
          let same = 0;
          const tick = (): void => {
            const now = frame();
            same = now === last ? same + 1 : 0;
            last = now;
            if (same >= 5) done();
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
  };

  const scrollY = async (page: Page): Promise<number> =>
    await page.evaluate(() => document.getElementById('scene-scroller')?.scrollTop ?? 0);
  const view = async (page: Page) =>
    await page.evaluate(() => {
      const box = document.querySelector('.fy-render-pan') as HTMLElement;
      const shown = (
        document.querySelector('img[data-fy-render-diagram="true"]') as HTMLImageElement
      ).getBoundingClientRect();
      return { left: shown.left, scale: Number(box.getAttribute('data-fy-render-scale')), top: shown.top };
    });

  /** A real touch drag through the browser's input pipeline, so `touch-action` decides who scrolls. */
  const touchDrag = async (
    page: Page,
    from: { readonly x: number; readonly y: number },
    by: { readonly x: number; readonly y: number },
  ): Promise<void> => {
    const cdp = await page.context().newCDPSession(page);
    const steps = 12;
    await cdp.send('Input.dispatchTouchEvent', { touchPoints: [{ x: from.x, y: from.y }], type: 'touchStart' });
    for (let step = 1; step <= steps; step += 1) {
      await cdp.send('Input.dispatchTouchEvent', {
        touchPoints: [{ x: from.x + (by.x * step) / steps, y: from.y + (by.y * step) / steps }],
        type: 'touchMove',
      });
      // one frame between moves, so the browser sees a drag and not a jump
      await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => done())));
    }
    await cdp.send('Input.dispatchTouchEvent', { touchPoints: [], type: 'touchEnd' });
    await gestureLanded(page);
    await cdp.detach();
  };

  const centreOf = async (page: Page): Promise<{ x: number; y: number }> => {
    const at = await pan(page).boundingBox();
    if (at === null) throw new Error('the pan box has no layout');
    return { x: at.x + at.width / 2, y: at.y + at.height / 2 };
  };

  for (const which of ['mermaid-tall', 'mermaid-wide'] as const) {
    test(`should scroll the page with a wheel over a diagram at rest: ${which}, at 1440x900`, async () => {
      // Arrange
      const scene = await openScene(which, VIEWPORTS[1]);
      const { page, shot } = scene;
      try {
        await waitForMermaidDiagram(page);
        await placeInLongPage(page);
        const before = await scrollY(page);
        const restView = await view(page);
        const at = await centreOf(page);

        // Act — a mouse wheel and a trackpad-sized wheel, both with the pointer over the picture.
        await page.mouse.move(at.x, at.y);
        await page.mouse.wheel(0, 300);
        await gestureLanded(page);
        await page.mouse.wheel(0, 40);
        await gestureLanded(page);

        // Assert — the page moved by the whole wheel, and the picture did not.
        should(await scrollY(page)).be.above(before + 300);
        should((await view(page)).scale).be.approximately(restView.scale, 0.001);
        await shot(`${which}-wheel-scrolled-past`);
      } finally {
        await scene.close();
      }
    }, 180_000);

    test(`should scroll the page with a touch drag over a diagram at rest: ${which}, at 390x844`, async () => {
      // Arrange
      const scene = await openScene(which, VIEWPORTS[0]);
      const { page, shot } = scene;
      try {
        await waitForMermaidDiagram(page);
        await placeInLongPage(page);
        const before = await scrollY(page);
        const restView = await view(page);
        const at = await centreOf(page);

        // Act — one finger, dragged up, starting on the picture.
        await touchDrag(page, { x: at.x, y: at.y + 60 }, { x: 0, y: -240 });

        // Assert — the page scrolled with the finger and the picture stayed where it was.
        should(await scrollY(page)).be.above(before + 150);
        const after = await view(page);
        should(after.scale).be.approximately(restView.scale, 0.001);
        should(after.left).be.approximately(restView.left, 1);
        await shot(`${which}-touch-scrolled-past`);
      } finally {
        await scene.close();
      }
    }, 180_000);
  }

  test('should pan a zoomed-in picture with a touch drag instead of scrolling, at 390x844', async () => {
    // Arrange
    const scene = await openScene('mermaid-tall', VIEWPORTS[0]);
    const { page } = scene;
    try {
      await waitForMermaidDiagram(page);
      await placeInLongPage(page);
      for (let step = 0; step < 4; step += 1) await page.getByRole('button', { name: 'Zoom in' }).first().click();
      await page.waitForFunction(
        () => document.getAnimations().filter(each => each.playState === 'running').length === 0,
      );
      const before = await scrollY(page);
      const zoomed = await view(page);
      const at = await centreOf(page);

      // Act — drag up and left by a short way, well inside the picture's reach.
      await touchDrag(page, at, { x: -40, y: -40 });

      // Assert — the picture moved, the page stayed put.
      const after = await view(page);
      should(after.left).be.below(zoomed.left - 20);
      should(after.top).be.below(zoomed.top - 20);
      should(await scrollY(page)).be.approximately(before, 1);
    } finally {
      await scene.close();
    }
  }, 180_000);

  test('should hand a zoomed-in touch drag on to the page once the picture reaches its edge, at 390x844', async () => {
    // Arrange
    const scene = await openScene('mermaid-tall', VIEWPORTS[0]);
    const { page } = scene;
    try {
      await waitForMermaidDiagram(page);
      await placeInLongPage(page);
      for (let step = 0; step < 4; step += 1) await page.getByRole('button', { name: 'Zoom in' }).first().click();
      await page.waitForFunction(
        () => document.getAnimations().filter(each => each.playState === 'running').length === 0,
      );
      const at = await centreOf(page);
      const before = await scrollY(page);

      // Act — drag up far more than the picture can move: it runs out of picture and the rest is the page's.
      for (let round = 0; round < 6; round += 1) await touchDrag(page, { x: at.x, y: at.y + 120 }, { x: 0, y: -240 });

      // Assert
      should(await scrollY(page)).be.above(before + 100);
    } finally {
      await scene.close();
    }
  }, 180_000);
});

describe('fy-render component evidence — a picture that opens full-size', () => {
  test('should fit a tall picture to the stage in the block’s own fullscreen, and keep a small one off the full column', async () => {
    // Arrange — a 400x3000 picture in an 800x600 window.
    const scene = await openScene('image-tall', { height: 600, name: '800x600', width: 800 });
    const { page } = scene;
    try {
      await page.waitForSelector('button[data-fy-render-zoom-trigger] img');
      await page.waitForFunction(() => {
        const img = document.querySelector<HTMLImageElement>('button[data-fy-render-zoom-trigger] img');
        return img !== null && img.complete && img.naturalHeight === 3_000;
      });

      // Assert — inline, the button is as wide as the picture and no wider.
      const inline = await page.evaluate(() => {
        const button = document.querySelector<HTMLElement>('button[data-fy-render-zoom-trigger]');
        const img = button?.querySelector('img');
        return { button: button?.getBoundingClientRect().width ?? 0, img: img?.getBoundingClientRect().width ?? 0 };
      });
      should(Math.abs(inline.button - inline.img)).be.below(1);

      // Act — the block's own Fullscreen.
      await page.getByRole('button', { name: 'Fullscreen' }).click();
      await page.waitForSelector('[data-fy-render-fullscreen="true"]');
      await page.waitForFunction(
        () => document.getAnimations().filter(each => each.playState === 'running').length === 0,
      );

      // Assert — the picture fits the stage: it was 3000px tall before the button took the stage's box.
      const fitted = await page.evaluate(() => {
        const stage = document.querySelector<HTMLElement>('[data-fy-render-fullscreen="true"] .fy-render-stage');
        const img = document.querySelector<HTMLElement>(
          '[data-fy-render-fullscreen="true"] button[data-fy-render-zoom-trigger] img',
        );
        return {
          image: img?.getBoundingClientRect().height ?? Infinity,
          stage: stage?.getBoundingClientRect().height ?? 0,
        };
      });
      await scene.shot('image-tall-fullscreen', fitted);
      should(fitted.stage).be.above(0);
      should(fitted.image).be.belowOrEqual(fitted.stage + 1);
    } finally {
      await scene.close();
    }
  }, 120_000);
});
