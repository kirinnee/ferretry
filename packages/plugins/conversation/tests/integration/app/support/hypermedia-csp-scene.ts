/**
 * THE SCENE OF THE DURIAN-PARTS-UNDER-THE-REAL-POLICY TESTS (hypermedia-csp.visual.test.ts and hypermedia-csp-mermaid.visual.test.ts).
 *
 * The page, the server, the build of the scene and the helpers of one measurement, moved here unchanged from the single file those two
 * were one of. `hypermediaCspScene()` makes ONE scene (its own server, build and ledger): a test file calls it once, so two files in one
 * bun process share nothing.
 */
import { expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { buildWorkerChunk } from '../../../support/vite-scene.ts';
import { fyRenderIntegrationFixture } from './fy-render-integration-fixture.ts';

/** The folder of the tests (`tests/integration/app`), where the scene's fixtures live. */
const packageRoot = resolve(import.meta.dir, '..');
const durianRoot = dirname(
  createRequire(join(packageRoot, '../../../package.json')).resolve('durian-hypermedia/package.json'),
);

const SCENE_CSS = `
  html, body, #root { height: 100%; margin: 0; }
  .scene-chat { box-sizing: border-box; display: flex; flex-direction: column; inset: 0; position: fixed; }
  .scene-chat .fy-chat-log { flex: 1 1 0; }
`;

/** Durian's `build-css.ts`, run the way the app's Vite plugin runs it (the package ships no `dist/`). */
const durianCss = async (): Promise<string> => {
  const { buildCss } = (await import(join(durianRoot, 'scripts/build-css.ts'))) as { buildCss: () => string };
  return buildCss();
};

/** The cwd the split build runs in: the metafile it prints names every input relative to it. */
export const BUILD_CWD = packageRoot;

const spawnJson = async <T>(args: readonly string[]): Promise<T> => {
  const child = Bun.spawn([process.execPath, ...args], { cwd: BUILD_CWD, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the split scene did not build (${code}):\n${stderr}\n${stdout}`);
  return JSON.parse(stdout.trim().split('\n').at(-1) as string) as T;
};

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
};

interface Report {
  /** Every violation, none tolerated: zod's `new Function` probe is off (`@ferretry/app/zod-jitless`, r12 H8). */
  readonly csp: string[];
  readonly trustedTypes: string[];
  readonly errors: string[];
  readonly foreign: string[];
}

interface Visit {
  readonly page: Page;
  readonly report: () => Promise<Report>;
  readonly close: () => Promise<void>;
}

const PHONE = {
  viewport: { width: 390, height: 1_500 },
  deviceScaleFactor: 2,
  hasTouch: true,
  isMobile: true,
} as const;

/** What the page counts for itself, installed before any of the page's own script. */
const COLLECT = `(() => {
  const s = (window.__h4 = { csp: [], errors: [] });
  document.addEventListener('securitypolicyviolation', e => s.csp.push(e.effectiveDirective + ' ' + (e.blockedURI || '') + ' ' + (e.sourceFile || '').split('/').pop() + ':' + e.lineNumber + ':' + e.columnNumber + ' ' + (e.sample || '').slice(0, 80)));
  window.addEventListener('error', e => s.errors.push(String(e.message).slice(0, 200)));
  window.addEventListener('unhandledrejection', e => s.errors.push('rejection ' + String(e.reason).slice(0, 200)));
})();`;

/**
 * Waits for an expression to be true by asking the page, NOT with `page.waitForFunction`: that compiles its predicate in the
 * page with `new Function`, which the page's Trusted Types policy rightly refuses and counts as a violation of the very
 * thing under test. `evaluate` goes through the debugger protocol and touches nothing the page's policy governs.
 * Resolves `false` on the deadline (the caller's next assertion says what was missing).
 */
const until = async (page: Page, expression: string, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await page.evaluate(expression)) === true) return true;
    await page.waitForTimeout(100);
  }
  return false;
};

/** Steps every stepped part once, opens the first animation in 3D when the page offers it, and lets drawing settle. */
const exercise = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    for (const button of document.querySelectorAll<HTMLButtonElement>('.dh-doc .btn-go'))
      if (!button.disabled) button.click();
    for (const box of document.querySelectorAll('.dh-doc [data-dh-mermaid]')) box.scrollIntoView({ block: 'center' });
  });
  const has3d = await page.evaluate(() => document.querySelector('.dh-doc button.scn-mode') !== null);
  if (has3d) {
    await page.evaluate(() => {
      const stage = document.querySelector('.dh-doc .scn');
      if (stage !== null && stage.querySelector('.scn3') === null)
        stage.querySelector<HTMLButtonElement>('button.scn-mode')?.click();
    });
    await until(
      page,
      "document.querySelector('.dh-doc .scn3 canvas') !== null && document.querySelector('.dh-doc .scn3-loading') === null",
      15_000,
    );
  }
  const hasDiagram = await page.evaluate(() => document.querySelector('.dh-doc [data-dh-mermaid]') !== null);
  if (hasDiagram)
    await until(
      page,
      `document.querySelector('.dh-doc [data-dh-mermaid] img[src^="data:image/svg+xml"]') !== null || document.querySelector('.dh-doc [data-fy-render-failure], .dh-doc .fy-render--fallback') !== null`,
      20_000,
    );
  await page.waitForTimeout(hasDiagram || has3d ? 500 : 250);
};

/** Every way an author's text could have become a live part of the page, found in the message's own subtree. */
const DANGER = `(() => {
  const doc = document.querySelector('.dh-doc');
  // A message over a pre-parse limit (r12 H11a) is plain text with its note: nothing of it is drawn, so there is nothing to find.
  if (doc === null) return document.querySelector('[data-fy-plain-note] + pre.fy-hm-plain') !== null ? [] : ['no .dh-doc'];
  const found = [];
  for (const el of doc.querySelectorAll('script, object, embed, foreignObject, frame, base, meta, link')) found.push(el.tagName);
  for (const frame of doc.querySelectorAll('iframe')) {
    const sandbox = frame.getAttribute('sandbox') || '';
    if (!frame.hasAttribute('data-fy-render-frame') || !/\\ballow-scripts\\b/.test(sandbox) || /allow-same-origin/.test(sandbox)) found.push('iframe ' + sandbox);
  }
  for (const el of doc.querySelectorAll('*')) {
    for (const attr of el.attributes) {
      if (/^on/i.test(attr.name)) found.push(el.tagName + '[' + attr.name + ']');
      if (/^(href|src|action|formaction|xlink:href)$/i.test(attr.name) && /^\\s*(javascript|vbscript|data|file|blob):/i.test(attr.value) && !(el.tagName === 'IMG' && /^data:image\\/(png|gif|jpeg|webp|svg\\+xml)[;,]/i.test(attr.value))) found.push(el.tagName + '[' + attr.name + '=' + attr.value.slice(0, 24) + ']');
    }
  }
  // Durian's own svg (an animation stage, an icon in a callout or a control); anything else is author markup.
  for (const svg of doc.querySelectorAll('svg')) {
    if (!svg.closest('.scn, .callout-icon, .banner-icon, button, .btn, .chart, .tier, .align, .human-chip, .dh-mouse, summary, .dh-spin, .fy-render, [data-fy-render-type]')) found.push('svg in ' + (svg.parentElement ? svg.parentElement.className : '?'));
  }
  return found;
})()`;

export const expectClean = async (visit: Visit, label: string): Promise<void> => {
  const report = await visit.report();
  const danger = await visit.page.evaluate(DANGER);
  expect({ label, csp: report.csp }).toEqual({ label, csp: [] });
  expect({ label, trustedTypes: report.trustedTypes }).toEqual({ label, trustedTypes: [] });
  expect({ label, errors: report.errors }).toEqual({ label, errors: [] });
  expect({ label, foreign: report.foreign }).toEqual({ label, foreign: [] });
  expect({ label, danger: danger as string[] }).toEqual({ label, danger: [] });
  const wide = await visit.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect({ label, wide }).toEqual({ label, wide: false });
};

export type { Visit };
export { exercise };

/** One scene: its own server, build and request ledger. `start` is a file's `beforeAll`, `stop` its `afterAll`. */
export const hypermediaCspScene = () => {
  let browser: Browser;
  let directory = '';
  let server: ReturnType<typeof Bun.serve> | undefined;
  let origin = '';
  /** The pathnames the server was asked for, in order: what "fetched" means for the 3D chunk. */
  const ledger: string[] = [];
  /** The Durian worker as the app builds it. */
  let workerCode = '';
  /** The same worker with a parse that never returns (`fixtures/slow-durian-worker.ts`), given to one page only so tests may overlap. */
  let slowWorkerCode = '';
  /** Every input of the split build, relative to `BUILD_CWD`: what the bundle holds. */
  let bundleInputs: readonly string[] = [];
  const FIXTURES: { readonly name: string; readonly file: string }[] = [];

  const start = async (): Promise<void> => {
    browser = await sharedChromium();
    const fixture = await fyRenderIntegrationFixture();
    const headers = await readFile(resolve(packageRoot, '../../../../../app/public/_headers'), 'utf8');
    const policy =
      headers
        .split('\n')
        .find(line => line.trim().startsWith('Content-Security-Policy:'))
        ?.trim()
        .slice('Content-Security-Policy:'.length)
        .trim() ?? '';
    if (!policy.includes("require-trusted-types-for 'script'")) throw new Error('the real policy lost Trusted Types');
    workerCode = await buildWorkerChunk(resolve(packageRoot, '../../../app/hypermedia/durian-worker.ts'));
    slowWorkerCode = await buildWorkerChunk(resolve(packageRoot, 'fixtures/slow-durian-worker.ts'));
    directory = await mkdtemp(join(tmpdir(), 'ferretry-hypermedia-parts-'));
    const built = await spawnJson<{ chunks: string[]; inputs: string[] }>([
      resolve(packageRoot, 'fixtures/hypermedia-split-build.ts'),
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/hypermedia-parts-scene.tsx'),
      // The app's own start-up module, run before the scene's first schema (see the split build's `--first`).
      '--first',
      resolve(packageRoot, '../../../../../app/src/security/zod-jitless.ts'),
    ]);
    bundleInputs = built.inputs;
    const css = `${fixture.appCss}\n${await durianCss()}\n${SCENE_CSS}`;
    for (const kind of ['format', 'hostile'])
      for (const file of (await readdir(join(durianRoot, 'fixtures', kind))).sort())
        FIXTURES.push({ name: `${kind}/${file}`, file: join(durianRoot, 'fixtures', kind, file) });

    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async request => {
        const path = new URL(request.url).pathname;
        ledger.push(path);
        const secured = (body: string | Blob, type: string): Response =>
          new Response(body, { headers: { 'content-security-policy': policy, 'content-type': type } });
        if (path === '/') {
          return secured(
            `<!doctype html><html lang="en" data-theme="studio-light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/first.js"></script><script type="module" src="/scene.js"></script></body></html>`,
            'text/html; charset=utf-8',
          );
        }
        if (path === '/app.css') return secured(css, CONTENT_TYPES['.css'] ?? '');
        // The Durian worker, built the app's way and served under the page's real policy (a worker script's own response
        // carries the policy it runs under).
        if (path === '/assets/durian-worker-test.js') return secured(workerCode, CONTENT_TYPES['.js'] ?? '');
        if (path === '/fy-render-sandbox.html')
          return new Response(fixture.shell, {
            headers: {
              'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
              'content-type': 'text/html; charset=utf-8',
            },
          });
        if (path === '/fy-render-mermaid.js')
          return new Response(fixture.mermaid, { headers: { 'content-type': CONTENT_TYPES['.js'] ?? '' } });
        if (path === '/fy-render-lottie.js')
          return new Response(fixture.lottie, { headers: { 'content-type': CONTENT_TYPES['.js'] ?? '' } });
        if (path.startsWith('/fixture/')) {
          const found = FIXTURES.find(entry => `/fixture/${entry.name}` === decodeURIComponent(path));
          return found === undefined
            ? new Response('no fixture', { status: 404 })
            : secured(Bun.file(found.file), 'text/plain; charset=utf-8');
        }
        const name = path.slice(1);
        if (/^[\w.-]+$/u.test(name)) {
          const file = Bun.file(join(directory, name));
          if (await file.exists()) {
            const ext = name.slice(name.lastIndexOf('.'));
            return secured(file, CONTENT_TYPES[ext] ?? 'application/octet-stream');
          }
        }
        return new Response('not here', { status: 404 });
      },
    });
    origin = server.url.origin;
  };

  const stop = async (): Promise<void> => {
    server?.stop(true);
    if (directory !== '') await rm(directory, { force: true, recursive: true });
  };

  /** `slow` gives this page alone the worker whose parse never returns, and `init` runs before the page's own script. */
  const open = async (
    query: string,
    options: { readonly slow?: true; readonly init?: string } = {},
  ): Promise<Visit> => {
    const context: BrowserContext = await browser.newContext({ ...PHONE, colorScheme: 'light' });
    const foreign: string[] = [];
    await context.route('**/*', async route => {
      const url = route.request().url();
      if (options.slow === true && new URL(url).pathname === '/assets/durian-worker-test.js')
        return await route.fulfill({ response: await route.fetch(), body: slowWorkerCode });
      if (new URL(url).origin === origin || url.startsWith('data:') || url.startsWith('blob:'))
        return await route.continue();
      foreign.push(url);
      return await route.abort();
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(String(error.message).slice(0, 200)));
    await page.addInitScript(COLLECT);
    if (options.init !== undefined) await page.addInitScript(options.init);
    await page.goto(`${origin}/?${query}&theme=studio-light`);
    await until(page, 'window.fyPartsReady === true', 20_000);
    // The message is read in the Durian worker, so the page has the plain text first: wait until it is a document or says why not.
    await until(page, "document.querySelector('.dh-doc, [data-fy-plain-note]') !== null", 20_000);
    const collected = async (): Promise<Report> => {
      const seen = await page.evaluate(() => (window as unknown as { __h4: { csp: string[]; errors: string[] } }).__h4);
      return {
        csp: seen.csp,
        trustedTypes: seen.csp.filter(
          entry => entry.startsWith('require-trusted-types-for') || entry.startsWith('trusted-types'),
        ),
        errors: [...seen.errors, ...errors],
        foreign,
      };
    };
    // The report is read when asked, after the page has had its say.
    return { page, report: collected, close: async () => await context.close() };
  };

  return { FIXTURES, ledger, bundleInputs: (): readonly string[] => bundleInputs, start, stop, open };
};

export type HypermediaCspScene = ReturnType<typeof hypermediaCspScene>;

/** The quarters of the fixtures given (of 4: every 4th fixture each), as `it.concurrent` cases of the file that calls this. */
export const quarterCases = (scene: HypermediaCspScene, parts: readonly number[]): void => {
  const { FIXTURES, open } = scene;
  // The 91 fixtures are split into 4 tests (every 4th fixture each); a fixture has its own context and page. The tests are
  // `it.concurrent`, so those of one file overlap, and a failure names its fixtures. No fixture is dropped.
  for (const part of parts)
    it.concurrent(`draws its quarter ${part + 1} of 4 of the fixtures with 0 CSP violations, 0 Trusted Types errors, 0 off-origin requests and no live author node`, async () => {
      const failures: string[] = [];
      const plain: string[] = [];
      for (const { name } of FIXTURES.filter((_, index) => index % 4 === part)) {
        const visit = await open(`fixture=${encodeURIComponent(name)}`);
        try {
          await exercise(visit.page);
          await expectClean(visit, name);
          if (await visit.page.evaluate(() => document.querySelector('[data-fy-plain-note]') !== null))
            plain.push(name);
        } catch (error) {
          failures.push(`${name}: ${error instanceof Error ? error.message.slice(0, 400) : String(error)}`);
        } finally {
          await visit.close();
        }
      }
      expect(failures).toEqual([]);
      // Only a hostile fixture may be over a pre-parse limit: no fixture of the format is shown as plain text.
      expect(plain.filter(name => !name.startsWith('hostile/'))).toEqual([]);
    }, 300_000);
};
