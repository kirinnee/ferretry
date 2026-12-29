/**
 * (FIVE FILES `hypermedia-csp*.visual.test.ts` EACH CALL `defineCspSuite` WITH ONE SLICE: the fixtures are 184 now and one file took 51 s, more
 * than the 30 s a test file may take. `format1` / `format2` are the halves of Durian's 92 format fixtures, `parts1` / `parts2` the halves of its 21
 * hostile ones, the 68 of its parts' own and three of ours, and `claims` the tests about one part.)
 *
 * EVERY DURIAN PART UNDER THE APP'S REAL POLICY, in real Chromium (r12 H4).
 *
 * The page is served with the exact `Content-Security-Policy` `packages/app/public/_headers` gives the app (Trusted Types
 * included: `require-trusted-types-for 'script'`, three named policies), and holds the REAL `Transcript` over one fake
 * assistant message: each of Durian's 181 fixtures (92 of its format, 21 hostile, 68 of its parts' own) and three of ours in turn. For each, after every stepped
 * part is stepped and the first animation is opened in 3D, it measures:
 *   - 0 `securitypolicyviolation` events and 0 Trusted Types errors (the two are one event family, counted apart);
 *   - 0 uncaught errors and 0 requests to any origin but the scene's own (a `data:` / `blob:` URL is not a request out);
 *   - nothing the author wrote is a live element of the page: no `<script>`, no `<object>`/`<embed>`, no `<foreignObject>`,
 *     no `<iframe>` that is not one of OUR sandbox frames, no `on*` attribute, no `javascript:` / `data:` link;
 *   - every `<svg>` in the message is Durian's own chrome (an animation stage, an icon), never author markup.
 * And then the claims that are about one part: a ```mermaid part is `<img src="data:image/svg+xml…">` made by OUR sandbox
 * frame; Durian's in-page mermaid and its HTML-string sinks are not in the bundle; the 3D stage is a lazy chunk, fetched
 * when a reader opens a 3D view and not before; a context lost or WebGL unavailable falls back to the flat view.
 *
 * One phone, light. Chromium evidence is not Safari evidence.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { drawnStyles } from '../../../../app/vite-durian.ts';
import { buildWorkerChunk } from '../../../support/vite-scene.ts';
import { fyRenderIntegrationFixture } from './fy-render-integration-fixture.ts';
import { scanForHtmlSinks } from './sink-scan.ts';

const packageRoot = resolve(import.meta.dir, '..');
const durianRoot = dirname(
  createRequire(join(packageRoot, '../../../package.json')).resolve('durian-markdown/package.json'),
);

/**
 * How many tests the fixtures (91 when this was measured, 184 now) are dealt into, each `it.concurrent` (a fixture goes to part `index % PARTS`). Measured on a
 * test server (32 cores, load 30-150, file alone, three runs per row): 4 parts 32.6 / 35.1 s, 8 parts 24.7 / 24.3 s (12 parts
 * 22.2 / 27.5 s: no clearer gain than 8). The work per fixture is CPU (opening a page) plus a fixed 250 / 500 ms look that
 * stays as it was, so more parts let one part's wait be another's work.
 */
const PARTS = 8;
/** How often `until` asks a page whether it is ready, in ms (it was 100: a page was ready up to 100 ms before the test noticed). */
const READY_POLL_MS = 25;

const SCENE_CSS = `
  html, body, #root { height: 100%; margin: 0; }
  .scene-chat { box-sizing: border-box; display: flex; flex-direction: column; inset: 0; position: fixed; }
  .scene-chat .fy-chat-log { flex: 1 1 0; }
`;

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
/** Messages of ours: a mermaid diagram and an attack through one (Durian's own fixtures until 0.6.2), and a cited list of references. */
const OUR_MESSAGES = join(packageRoot, 'fixtures/durian-messages');

/** Durian's `build-css.ts`, run the way the app's Vite plugin runs it (the package ships no `dist/`), and the sheets the app keeps of it. */
const durianCss = async (): Promise<string> => {
  const { buildCss } = (await import(join(durianRoot, 'scripts/build-css.ts'))) as { buildCss: () => string };
  return drawnStyles(buildCss());
};

/** The cwd the split build runs in: the metafile it prints names every input relative to it. */
const BUILD_CWD = packageRoot;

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

/** The slices: each half of the format fixtures, each half of the rest (hostile, parts, ours), and the claims. A half takes every second fixture of its list. */
export type CspSlice = 'format1' | 'format2' | 'parts1' | 'parts2' | 'claims';

/** Which fixtures of a kind a slice draws. */
const wanted = (slice: CspSlice, kind: string): boolean =>
  slice === 'claims'
    ? kind === 'ours'
    : slice.startsWith('format')
      ? kind === 'format'
      : kind === 'hostile' || kind === 'ours' || kind.startsWith('part-');

/** The fixtures of each half: 46 and 46 of the 92 of the format; 46 and 46 of the 92 hostile, parts' and ours. */
const HALF_SIZE = 46;

export function defineCspSuite(slice: CspSlice): void {
  beforeAll(async () => {
    // The three files may run in one process: nothing of a file before is left in the lists.
    FIXTURES.length = 0;
    ledger.length = 0;
    // The seven preparations need nothing of each other: Chrome, the fy-render fixture, the page policy, the two worker chunks, the split
    // build (a child process) and Durian's css start together, so the file waits for the slowest of them and not for their sum.
    directory = await mkdtemp(join(tmpdir(), 'ferretry-hypermedia-parts-'));
    const [chromium, fixture, headers, worker, slowWorker, built, durian] = await Promise.all([
      sharedChromium(),
      fyRenderIntegrationFixture(),
      readFile(resolve(packageRoot, '../../../../../app/public/_headers'), 'utf8'),
      buildWorkerChunk(resolve(packageRoot, '../../../app/hypermedia/durian-worker.ts')),
      buildWorkerChunk(resolve(packageRoot, 'fixtures/slow-durian-worker.ts')),
      spawnJson<{ chunks: string[]; inputs: string[] }>([
        resolve(packageRoot, 'fixtures/hypermedia-split-build.ts'),
        '--out',
        directory,
        '--entry',
        resolve(packageRoot, 'fixtures/hypermedia-parts-scene.tsx'),
        // The app's own start-up module, run before the scene's first schema (see the split build's `--first`).
        '--first',
        resolve(packageRoot, '../../../../../app/src/security/zod-jitless.ts'),
      ]),
      durianCss(),
    ]);
    browser = chromium;
    workerCode = worker;
    slowWorkerCode = slowWorker;
    bundleInputs = built.inputs;
    const policy =
      headers
        .split('\n')
        .find(line => line.trim().startsWith('Content-Security-Policy:'))
        ?.trim()
        .slice('Content-Security-Policy:'.length)
        .trim() ?? '';
    if (!policy.includes("require-trusted-types-for 'script'")) throw new Error('the real policy lost Trusted Types');
    const css = `${fixture.appCss}\n${durian}\n${SCENE_CSS}`;
    const parts = (await readdir(join(durianRoot, 'src/parts'), { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && existsSync(join(durianRoot, 'src/parts', entry.name, 'fixtures')))
      .map(entry => ({ kind: `part-${entry.name}`, folder: join(durianRoot, 'src/parts', entry.name, 'fixtures') }));
    const picsDir = join(import.meta.dir, 'zz-pics');
    for (const file of (await readdir(picsDir)).filter(n => n.endsWith('.dh.md')).sort())
      FIXTURES.push({ name: 'pics/' + file, file: join(picsDir, file) });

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
  }, 300_000);

  afterAll(async () => {
    server?.stop(true);
    if (directory !== '') await rm(directory, { force: true, recursive: true });
  });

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

  const DESK = {
    viewport: { width: 1280, height: 1000 },
    deviceScaleFactor: 1,
    hasTouch: false,
    isMobile: false,
  } as const;
  const current = { wide: false, dark: false };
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
   * Resolves `false` on the deadline (the caller's next assertion says what was missing). It looks every `READY_POLL_MS`: that is
   * how soon after a page is READY the test moves on (no deadline and no "nothing happens" wait is shortened by it).
   */
  const until = async (page: Page, expression: string, timeoutMs: number): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if ((await page.evaluate(expression)) === true) return true;
      await page.waitForTimeout(READY_POLL_MS);
    }
    return false;
  };

  /** `slow` gives this page alone the worker whose parse never returns, and `init` runs before the page's own script. */
  const open = async (
    query: string,
    options: { readonly slow?: true; readonly init?: string } = {},
  ): Promise<Visit> => {
    const context: BrowserContext = await browser.newContext({
      ...(current.wide ? DESK : PHONE),
      colorScheme: current.dark ? 'dark' : 'light',
    });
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
    await page.goto(`${origin}/?${query}&theme=${current.dark ? 'studio-dark' : 'studio-light'}`);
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

  const expectClean = async (visit: Visit, label: string): Promise<void> => {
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

  describe('pictures', () => {
    it('shoots each document at 390 and 1280, light and dark, before and after its steps', async () => {
      const out = process.env['PIC_OUT'] ?? '/tmp/pics-out';
      const who = process.env['WHO'] ?? 'x';
      await mkdir(out, { recursive: true });
      const log: string[] = [];
      for (const wide of [true, false])
        for (const dark of [false, true])
          for (const { name } of FIXTURES) {
            current.wide = wide;
            current.dark = dark;
            const visit = await open('fixture=' + encodeURIComponent(name));
            const tag =
              name.replace('pics/', '').replace('.dh.md', '') +
              '-' +
              (wide ? '1280' : '390') +
              '-' +
              (dark ? 'dark' : 'light');
            try {
              await visit.page.waitForTimeout(600);
              const first = visit.page.locator('.fy-chat-log__messages');
              await first.screenshot({ path: join(out, who + '--' + tag + '--a-start.png') });
              await exercise(visit.page);
              await first.screenshot({ path: join(out, who + '--' + tag + '--b-stepped.png') });
              log.push('ok ' + tag);
            } catch (error) {
              log.push('FAIL ' + tag + ' ' + (error instanceof Error ? error.message.slice(0, 200) : String(error)));
            } finally {
              await visit.close();
            }
          }
      console.log('PICLOG\n' + log.join('\n'));
      expect(log.filter(l => l.startsWith('FAIL'))).toEqual([]);
    }, 900_000);
  });

  describe('probe', () => {
    it('reads the computed font of a table cell and the controls', async () => {
      current.wide = true;
      current.dark = false;
      const out: string[] = [];
      for (const name of ['pics/6-wide-table.dh.md', 'pics/1-terminal.dh.md']) {
        const visit = await open('fixture=' + encodeURIComponent(name));
        try {
          await visit.page.waitForTimeout(500);
          const got = await visit.page.evaluate(() => {
            const pick = (sel: string): unknown => {
              const el = document.querySelector(sel);
              if (el === null) return 'none: ' + sel;
              const cs = getComputedStyle(el);
              const doc = getComputedStyle(document.querySelector('.dh-doc') as Element);
              return {
                sel,
                tag: el.tagName,
                cls: String(el.getAttribute('class')),
                family: cs.fontFamily.slice(0, 120),
                weight: cs.fontWeight,
                docFamily: doc.fontFamily.slice(0, 120),
                fontData: doc.getPropertyValue('--font-data').slice(0, 100),
                fontSans: doc.getPropertyValue('--font-sans').slice(0, 100),
                fontProse: doc.getPropertyValue('--font-prose').slice(0, 100),
              };
            };
            return [pick('.dh-doc td'), pick('.dh-doc th'), pick('.dh-doc button'), pick('.fy-hm'), pick('.dh-doc')];
          });
          out.push(name + ' ' + JSON.stringify(got));
        } finally {
          await visit.close();
        }
      }
      console.log('PROBE\n' + out.join('\n'));
      expect(out.length).toBe(2);
    }, 120_000);
  });
}

defineCspSuite('format1');
