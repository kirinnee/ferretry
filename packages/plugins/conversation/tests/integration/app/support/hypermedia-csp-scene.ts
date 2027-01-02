/**
 * (SEVEN FILES `hypermedia-csp*.visual.test.ts` EACH CALL `defineCspSuite` WITH ONE SLICE: the fixtures are 184 now and one file took 51 s, more
 * than the 30 s a test file may take. `format1` / `format2` are the halves of Durian's 92 format fixtures, `parts1` / `parts2` the halves of its 21
 * hostile ones, the 68 of its parts' own and three of ours. The tests about one part are three slices: `above` what is drawn above the line that is
 * read, `handled` what a person moves, and `claims` the others.)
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
 * And then the claims that are about one part: an `interactive` part runs in OUR frame and nowhere
 * else; no HTML-string sink is in the bundle; the 3D stage is a lazy chunk, fetched
 * when a reader opens a 3D view and not before; a context lost or WebGL unavailable falls back to the flat view.
 *
 * One phone, light. Chromium evidence is not Safari evidence.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { PARSE_BUDGET_MS } from '../../../../app/hypermedia/durian-reader.ts';
import { drawnStyles } from '../../../../app/vite-durian.ts';
import { buildWorkerChunk } from '../../../support/vite-scene.ts';
import { fyRenderIntegrationFixture } from './fy-render-integration-fixture.ts';
import { scanForHtmlSinks } from './sink-scan.ts';

const packageRoot = resolve(import.meta.dir, '..');
const durianRoot = dirname(
  createRequire(join(packageRoot, '../../../package.json')).resolve('durian-markdown/package.json'),
);

/**
 * How many parts the fixtures (91 when this was measured, 184 now) are dealt into, drawn at the same time inside ONE test (a fixture goes to part `index % PARTS`). Measured on a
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
/** Messages of ours: an interactive part and an attack through one, and a cited list of references. */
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

/** The slices: each half of the format fixtures, each half of the rest (hostile, parts, ours), and the claims in three. A half takes every second fixture of its list. */
export type CspSlice = 'format1' | 'format2' | 'parts1' | 'parts2' | ClaimSlice;
type ClaimSlice = 'claims' | 'above' | 'handled';
const isClaims = (slice: CspSlice): slice is ClaimSlice => ['claims', 'above', 'handled'].includes(slice);

/** Which fixtures of a kind a slice draws. */
const wanted = (slice: CspSlice, kind: string): boolean =>
  isClaims(slice)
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
    // The seven preparations need nothing of each other: Chrome, the shells and sheets, the page policy, the two worker chunks, the split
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
    const listed: { name: string; file: string }[] = [];
    for (const { kind, folder } of [
      { kind: 'format', folder: join(durianRoot, 'fixtures/format') },
      { kind: 'hostile', folder: join(durianRoot, 'fixtures/hostile') },
      ...parts.sort((a, b) => a.kind.localeCompare(b.kind)),
      { kind: 'ours', folder: OUR_MESSAGES },
    ])
      if (wanted(slice, kind))
        for (const file of (await readdir(folder)).filter(name => name.endsWith('.dh.md')).sort())
          listed.push({ name: `${kind}/${file}`, file: join(folder, file) });
    FIXTURES.push(...listed.filter((_, index) => isClaims(slice) || index % 2 === (slice.endsWith('1') ? 0 : 1)));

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
        if (path === '/fy-render-html.html')
          return new Response(fixture.html, {
            headers: {
              'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
              'content-type': 'text/html; charset=utf-8',
            },
          });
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
  // A browser's notice that a box was measured again in the next frame: no fault, and nothing threw.
  const notice = 'ResizeObserver loop completed with undelivered notifications.';
  window.addEventListener('error', e => e.message === notice || s.errors.push(String(e.message).slice(0, 200)));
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

  /** Steps every stepped part once, opens the first animation in 3D when the page offers it, and lets drawing settle. */
  const exercise = async (page: Page): Promise<void> => {
    await page.evaluate(() => {
      for (const button of document.querySelectorAll<HTMLButtonElement>('.dh-doc .btn-go'))
        if (!button.disabled) button.click();
      for (const box of document.querySelectorAll('.dh-doc [data-fy-interactive]'))
        box.scrollIntoView({ block: 'center' });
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
    const interactive = await page.evaluate(() => document.querySelector('.dh-doc [data-fy-interactive]') !== null);
    if (interactive) await until(page, "document.querySelector('.dh-doc iframe[data-ready]') !== null", 20_000);
    await page.waitForTimeout(interactive || has3d ? 500 : 250);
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
    if (!frame.classList.contains('fy-interactive-frame') || !/\\ballow-scripts\\b/.test(sandbox) || /allow-same-origin/.test(sandbox)) found.push('iframe ' + sandbox);
  }
  for (const el of doc.querySelectorAll('*')) {
    for (const attr of el.attributes) {
      if (/^on/i.test(attr.name)) found.push(el.tagName + '[' + attr.name + ']');
      if (/^(href|src|action|formaction|xlink:href)$/i.test(attr.name) && /^\\s*(javascript|vbscript|data|file|blob):/i.test(attr.value) && !(el.tagName === 'IMG' && /^data:image\\/(png|gif|jpeg|webp|svg\\+xml)[;,]/i.test(attr.value))) found.push(el.tagName + '[' + attr.name + '=' + attr.value.slice(0, 24) + ']');
    }
  }
  // Durian's own svg (an animation stage, a part's drawing, the line of a \`:spark\` made of its numbers, an icon in a callout or a control); anything else is author markup.
  for (const svg of doc.querySelectorAll('svg')) {
    if (!svg.closest('[data-dh-part]:not([data-dh-part="svg"]), .scn, .spark, .callout-icon, .banner-icon, button, .btn, .chart, .tier, .align, .human-chip, .dh-mouse, summary, .dh-spin, .fy-interactive')) found.push('svg in ' + (svg.parentElement ? svg.parentElement.className : '?'));
  }
  return found;
})()`;

  /**
   * What a browser says inside a closed frame when its script asks for the page's cookies or its store: the refusal itself. It can come from no other
   * place, for the page is not sandboxed.
   */
  const REFUSED_IN_ITS_FRAME = /The document is sandboxed and lacks the 'allow-same-origin' flag/u;

  /** The message whose script reaches for the page around it, and what the browser answers it: the wall at work, whenever it comes. */
  const ATTACK = 'ours/interactive-attacks.dh.md';
  const REACHED_FOR_THE_PAGE =
    /Failed to read a named property 'document' from 'Window': Blocked a frame with origin "null" from accessing a cross-origin frame/u;

  /**
   * The attack is judged when it has been made: its picture cannot load, and only then its `onerror` reaches for the page. A look before that
   * judges nothing of it, and one just after it took the refusal for a fault of the page.
   */
  const expectRefused = async (visit: Visit): Promise<void> => {
    const deadline = Date.now() + 20_000;
    const refused = async (): Promise<boolean> =>
      (await visit.report()).errors.some(error => REACHED_FOR_THE_PAGE.test(error));
    while (!(await refused()) && Date.now() < deadline) await visit.page.waitForTimeout(READY_POLL_MS);
    const around = await visit.page.evaluate(() => ({
      title: document.title,
      text: document.body.textContent?.includes('The page around it stands.'),
    }));
    expect({ refused: await refused(), ...around }).toEqual({ refused: true, title: '', text: true });
  };

  const expectClean = async (visit: Visit, label: string): Promise<void> => {
    const report = await visit.report();
    const danger = await visit.page.evaluate(DANGER);
    expect({ label, csp: report.csp }).toEqual({ label, csp: [] });
    expect({ label, trustedTypes: report.trustedTypes }).toEqual({ label, trustedTypes: [] });
    const walls = (error: string): boolean =>
      REFUSED_IN_ITS_FRAME.test(error) || (label === ATTACK && REACHED_FOR_THE_PAGE.test(error));
    expect({ label, errors: report.errors.filter(error => !walls(error)) }).toEqual({
      label,
      errors: [],
    });
    expect({ label, foreign: report.foreign }).toEqual({ label, foreign: [] });
    expect({ label, danger: danger as string[] }).toEqual({ label, danger: [] });
    const wide = await visit.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect({ label, wide }).toEqual({ label, wide: false });
  };

  if (!isClaims(slice))
    describe(`Durian’s fixtures (${slice}) inside a transcript, under the real policy`, () => {
      it('has its half of the fixtures of the pinned version (92 + 92: a bump that adds or drops one is a review)', () => {
        expect(FIXTURES.length).toBe(HALF_SIZE);
      });

      // The fixtures are shared by PARTS parts that are drawn AT THE SAME TIME inside ONE test. WHY ONE TEST:
      // the 30-second file gate adds up the seconds of the tests of a file, and eight `it.concurrent` tests that overlap in time were
      // counted eightfold (8 x 15 s read as 120 s for a file that takes 12 to 18 s). One test shows the seconds the file really takes; the
      // work, the pages and the checks are the same. A fixture has its own context and page and is judged by the same `expectClean`; no
      // fixture is dropped (every one is in exactly one part). A part never ends the others: opening a page is inside the try, every
      // failure is collected with its fixture's name, and the test judges all of them together after every part has finished. The fixtures
      // really DRAWN are counted at the end, so a part that did nothing is red.
      it(`draws its fixtures in ${PARTS} parts at the same time with 0 CSP violations, 0 Trusted Types errors, 0 off-origin requests and no live author node`, async () => {
        // Each part takes the next one that waits, so no part is left alone with the long ones at the end. The attack message is first: what it
        // waits for passes while the others are drawn.
        const names = FIXTURES.map(({ name }) => name);
        const waiting = [...names.filter(name => name === ATTACK), ...names.filter(name => name !== ATTACK)];
        const parts = await Promise.all(
          Array.from({ length: PARTS }, async () => {
            const failures: string[] = [];
            const plain: string[] = [];
            let drawn = 0;
            for (let name = waiting.shift(); name !== undefined; name = waiting.shift()) {
              let visit: Visit | undefined;
              try {
                visit = await open(`fixture=${encodeURIComponent(name)}`);
                await exercise(visit.page);
                if (name === ATTACK) await expectRefused(visit);
                await expectClean(visit, name);
                drawn += 1;
                if (await visit.page.evaluate(() => document.querySelector('[data-fy-plain-note]') !== null))
                  plain.push(name);
              } catch (error) {
                failures.push(`${name}: ${error instanceof Error ? error.message.slice(0, 400) : String(error)}`);
              } finally {
                await visit?.close().catch(() => undefined);
              }
            }
            return { failures, plain, drawn };
          }),
        );
        expect(parts.flatMap(part => part.failures)).toEqual([]);
        expect(parts.reduce((total, part) => total + part.drawn, 0)).toBe(FIXTURES.length);
        // Only a hostile fixture may be over a pre-parse limit: no fixture of the format is shown as plain text.
        expect(parts.flatMap(part => part.plain).filter(name => !/^hostile\/|\/hostile-/u.test(name))).toEqual([]);
      }, 300_000);
    });

  if (isClaims(slice)) {
    /** The tests of one slice: nothing in the files of the others. */
    const only = (at: ClaimSlice, name: string, tests: () => void): void => {
      if (slice === at) describe(name, tests);
    };

    only('claims', 'an interactive part runs in our frame, under the page’s real policy', () => {
      it('its script moves its own page and nothing of ours, and its shell comes from this origin', async () => {
        const mid = ledger.length;
        const visit = await open('fixture=ours/interactive.dh.md');
        try {
          await exercise(visit.page);
          expect(await visit.page.locator('.dh-doc iframe').getAttribute('sandbox')).toBe('allow-scripts');
          const inside = visit.page.frameLocator('.dh-doc iframe');
          await inside.getByRole('button', { name: 'More' }).click();
          expect(await inside.locator('#litres').innerText()).toBe('2');
          expect(ledger.slice(mid)).toContain('/fy-render-html.html');
          await expectClean(visit, 'interactive');
        } finally {
          await visit.close();
        }
      }, 60_000);

      it('no library that draws from a string is in the bundle, and the containers are', () => {
        const inputs = bundleInputs.map(path => path.replace(/\\/gu, '/'));
        const library = /\/node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?(?:mermaid|dompurify|chart\.js|leaflet)\//u;
        expect(inputs.filter(path => library.test(path))).toEqual([]);
        expect(inputs.some(path => /src\/react\/containers\.tsx$/u.test(path))).toBe(true);
      });

      it('keeps every Durian source in the bundle free of an HTML-string sink, and reads every one of them', async () => {
        const own = bundleInputs.filter(path =>
          /durian-markdown[^/]*\/(?:node_modules\/durian-markdown\/)?src\//u.test(path),
        );
        expect(own.length).toBeGreaterThan(10);
        // The metafile's paths are relative to the cwd the build ran in (BUILD_CWD), and a file that cannot be read rejects.
        const scan = await scanForHtmlSinks(own, BUILD_CWD);
        expect({ scanned: scan.scanned, inMetafile: own.length }).toEqual({
          scanned: own.length,
          inMetafile: own.length,
        });
        expect(scan.hits).toEqual([]);
      });
    });

    only('claims', 'a cited list of references, under the real policy', () => {
      it('is drawn with its marks, opens a card on a tap, and a link in it leaves by the app’s own rule', async () => {
        const visit = await open('fixture=ours/references.dh.md');
        try {
          const drawn = await visit.page.evaluate(() => ({
            marks: [...document.querySelectorAll('.dh-doc .cite-mark')].map(mark => mark.textContent),
            entries: document.querySelectorAll('.dh-doc .refs-item').length,
            diff: document.querySelector('.dh-doc .code-block pre')?.textContent,
          }));
          // [@smith2020, p. 12] is one mark; the pair in one bracket is two.
          expect(drawn.marks).toHaveLength(3);
          expect(drawn.entries).toBe(2);
          expect(drawn.diff).toBe('- old line\n+ new line');
          await visit.page.locator('.dh-doc .cite-mark').first().tap();
          expect(await until(visit.page, "document.querySelector('.cite-card') !== null", 5_000)).toBe(true);
          const card = await visit.page.evaluate(async () => {
            const element = document.querySelector('.cite-card') as HTMLElement;
            // Where it comes to rest, not a frame of the way in (it moves a few pixels as it appears).
            await Promise.all(element.getAnimations().map(animation => animation.finished));
            const box = element.getBoundingClientRect();
            return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, high: window.innerHeight };
          });
          expect(card.left).toBeGreaterThanOrEqual(0);
          expect(card.right).toBeLessThanOrEqual(390);
          expect(card.top).toBeGreaterThanOrEqual(0);
          expect(card.bottom).toBeLessThanOrEqual(card.high);
          const before = visit.page.url();
          const link = await visit.page.evaluate(() => {
            const anchor = document.querySelector<HTMLAnchorElement>('.dh-doc .refs-item a[href^="https:"]');
            // Kept from opening a tab in this test: what is read is what the listener made of the anchor.
            document.addEventListener('click', event => event.preventDefault(), { once: true });
            anchor?.click();
            return { target: anchor?.target, rel: anchor?.rel };
          });
          expect(link).toEqual({ target: '_blank', rel: 'noopener noreferrer' });
          expect(visit.page.url()).toBe(before);
          await expectClean(visit, 'references');
        } finally {
          await visit.close();
        }
      }, 60_000);
    });

    only('claims', 'a formula in a sentence (phone)', () => {
      it('scrolls in itself where it is wider than its column, and stands on its line as Durian sets it where it is not', async () => {
        const visit = await open('fixture=ours/references.dh.md');
        try {
          const seen = await visit.page.evaluate(() => {
            const [short, long] = [...document.querySelectorAll<HTMLElement>('.dh-doc .math-inline')];
            if (short === undefined || long === undefined) throw new Error('two formulas are written');
            const at = (each: HTMLElement): readonly number[] => {
              const { left, top, width, height } = (each.querySelector('math') ?? each).getBoundingClientRect();
              return [left, top, width, height].map(side => Math.round(side * 2) / 2);
            };
            const ours = at(short);
            short.style.display = 'inline-block';
            short.style.overflow = 'visible';
            const theirs = at(short);
            long.scrollLeft = 10_000;
            return {
              ours,
              theirs,
              right: long.getBoundingClientRect().right,
              scrolled: long.scrollLeft > 0,
              cut: long.scrollHeight - long.clientHeight,
              end: Math.round(
                (long.querySelector('math')?.getBoundingClientRect().right ?? 0) - long.getBoundingClientRect().right,
              ),
              page: document.documentElement.scrollWidth,
            };
          });
          expect(seen.ours).toEqual(seen.theirs);
          expect(seen.right).toBeLessThanOrEqual(390);
          expect(seen.scrolled).toBe(true);
          expect(seen.end).toBeLessThanOrEqual(0);
          expect(seen.cut).toBeLessThanOrEqual(1);
          expect(seen.page).toBeLessThanOrEqual(390);
        } finally {
          await visit.close();
        }
      }, 60_000);
    });

    only('claims', 'a code walk whose files are written in it (phone)', () => {
      it('shows the lines of a step, folds the others, and goes to the next step at a press, with nothing beside the edge', async () => {
        const lines = Array.from(
          { length: 12 },
          (_, at) =>
            `const bed${String(at + 1)} = 'a long name of a bed that grows herbs beside the shed ${String(at + 1)}';`,
        );
        const text = [
          `${'`'.repeat(3)}codewalk`,
          '@file src/beds.ts',
          ...lines,
          '@step src/beds.ts#L1-L2',
          'The first two **beds**.',
          '@step src/beds.ts#L9-L12 focus=12',
          'The last ones.',
          '`'.repeat(3),
        ].join('\n');
        const visit = await open(`text=${encodeURIComponent(text)}`);
        try {
          const code = visit.page.locator('.dh-doc .cw .cw-code');
          await code.waitFor({ timeout: 20_000 });
          expect(await code.textContent()).toContain('const bed1 =');
          expect(await code.textContent()).not.toContain('const bed12 =');
          expect(await visit.page.locator('.dh-doc .cw .cw-notes strong').textContent()).toBe('beds');
          const beside = (): Promise<number> =>
            visit.page.evaluate(() =>
              Math.round(
                Math.max(
                  ...[...document.querySelectorAll('.dh-doc .cw, .dh-doc .cw .ch-row')].map(
                    each => each.getBoundingClientRect().right,
                  ),
                ) - window.innerWidth,
              ),
            );
          expect(await beside()).toBeLessThanOrEqual(0);
          await visit.page.locator('.dh-doc .cw .btn-go').tap();
          await until(
            visit.page,
            "document.querySelector('.dh-doc .cw .cw-code').textContent.includes('const bed12 =')",
            5_000,
          );
          expect(await code.textContent()).not.toContain('const bed1 =');
          expect(await beside()).toBeLessThanOrEqual(0);
          await expectClean(visit, 'a code walk');
        } finally {
          await visit.close();
        }
      }, 60_000);
    });

    only('claims', 'a letter at rest (phone)', () => {
      const FENCE = '`'.repeat(3);
      const CHART = `${FENCE}chart\nkind: bar\nx: [Roses, Herbs]\nseries:\n  - name: Litres\n    data: [12, 4]\n${FENCE}`;
      const LETTERS: Readonly<Record<string, string>> = {
        'three lines': 'The beds are wet.\\\nThe tap is closed.\\\nThe hose is rolled up.',
        'a sentence and a chart': `The beds are wet.\n\n${CHART}`,
        'a terminal first': `${FENCE}terminal\n$ water roses\nroses: 12 litres\nherbs: 4 litres\ndone\n${FENCE}\n\nThe beds are wet.`,
        'a heading first':
          '# The beds\n\nThey are wet, and the herbs beside them are wet too, and the tap is closed for the night.\n\nThe hose is rolled up.',
      };
      /** The height of the words of each letter, as it stands: received, sent, by file. */
      const HEIGHTS = `['.fy-peer-text > .fy-peer-body', '.fy-sent-text > .fy-sent-body', '.fy-peer-text .fy-handoff-text'].map(words => Math.round(document.querySelector(words).getBoundingClientRect().height))`;
      /** Whether the line under a heading is whole in the folded letter. */
      const SECOND_LINE = `['.fy-peer-text > .fy-peer-body', '.fy-sent-text > .fy-sent-body', '.fy-peer-text .fy-handoff-text'].map(words => { const box = document.querySelector(words); const line = box.querySelector('p'); return line.getBoundingClientRect().top + parseFloat(getComputedStyle(line).lineHeight) <= box.getBoundingClientRect().bottom + 1; })`;

      it('is two lines of words high, whatever part it holds, and opens whole', async () => {
        const visit = await open('text=');
        try {
          const rest: Record<string, readonly number[]> = {};
          const opened: Record<string, readonly number[]> = {};
          for (const [name, text] of Object.entries(LETTERS)) {
            await visit.page.evaluate(
              said => (window as unknown as { fyLetters: (text: string) => void }).fyLetters(said),
              text,
            );
            expect(await until(visit.page, "document.querySelectorAll('.dh-doc').length === 3", 20_000)).toBe(true);
            await visit.page.waitForTimeout(500);
            rest[name] = (await visit.page.evaluate(HEIGHTS)) as number[];
            if (name === 'a heading first') expect(await visit.page.evaluate(SECOND_LINE)).toEqual([true, true, true]);
            for (const more of await visit.page.locator('.fy-peer-more').all())
              if ((await more.getAttribute('aria-expanded')) === 'false')
                await more.evaluate(button => (button as HTMLElement).click());
            await visit.page.waitForTimeout(1_000);
            opened[name] = (await visit.page.evaluate(HEIGHTS)) as number[];
            await visit.page.evaluate(() => (window as unknown as { fyStream: (text: string) => void }).fyStream(''));
          }
          const lines = rest['three lines'] ?? [];
          expect(lines).toHaveLength(3);
          for (const [name, heights] of Object.entries(rest))
            for (const [at, height] of heights.entries()) {
              expect({ name, at, height, flat: height > 24 && height < 60 }).toEqual({ name, at, height, flat: true });
              expect({ name, at, more: (opened[name]?.[at] ?? 0) > height + 12 }).toEqual({ name, at, more: true });
            }
          await expectClean(visit, 'letters');
        } finally {
          await visit.close();
        }
      }, 60_000);
    });

    only('handled', 'a chart whose slider is moved', () => {
      const FENCE = '`'.repeat(3);
      const text = `${FENCE}chart\nkind: bar\ntitle: Water\ncontrols:\n  - slider: litres\n    label: Litres\n    min: 1\n    max: 10\n    value: 2\nlet:\n  days: range(1, 3)\n  each: litres * days\nx: days\nseries:\n  - name: roses\n    data: each\n${FENCE}`;
      const LOOK = `[...document.querySelectorAll('.dh-doc .chart svg rect[data-key]')].map(bar => ({
        key: bar.dataset.key, height: Number(bar.getAttribute('height')), clear: Number(bar.getAttribute('opacity') ?? 1),
      }))`;
      /** Every bar at each twentieth of a second after the slider went to its end: how high it is, how clear, and how often it is drawn. The page's own clock is stepped, so a slow computer sees the same. */
      const watch = async (page: Page): Promise<Bar[][]> => {
        await page.clock.install({ time: 0 });
        await page.clock.pauseAt(1_000);
        const frames = [(await page.evaluate(LOOK)) as Bar[]];
        await page.evaluate(`(() => {
          const slider = document.querySelector('.dh-doc .chart input[type=range]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, '10');
          slider.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        for (let step = 0; step < 20; step++) {
          await page.clock.runFor(50);
          // React draws what the step changed in a task of its own, which no clock holds.
          await page.evaluate(
            'new Promise(done => { const { port1, port2 } = new MessageChannel(); port1.onmessage = () => done(true); port2.postMessage(0); })',
          );
          frames.push((await page.evaluate(LOOK)) as Bar[]);
        }
        return frames;
      };
      type Bar = { readonly key: string; readonly height: number; readonly clear: number };
      /** What the bars that changed did: the heights between the first and the last, and whether one was faint or drawn twice. */
      const moved = (frames: readonly (readonly Bar[])[]) => {
        const first = new Map(frames[0]?.map(bar => [bar.key, bar.height]));
        return (frames.at(-1) ?? [])
          .filter(bar => Math.abs((first.get(bar.key) ?? bar.height) - bar.height) > 5)
          .map(({ key, height }) => {
            const seen = frames.map(bars => bars.filter(bar => bar.key === key));
            const [low, high] = [first.get(key) ?? 0, height].sort((a, b) => a - b) as [number, number];
            const between = new Set(
              seen.flat().flatMap(bar => (bar.height > low + 1 && bar.height < high - 1 ? [bar.height] : [])),
            );
            return {
              between: between.size,
              faint: seen.flat().some(bar => bar.clear < 1),
              twice: seen.some(bars => bars.length > 1),
            };
          });
      };

      it('glides: each bar grows through heights in between, never faint and never there twice; with less motion it jumps', async () => {
        const visit = await open(`text=${encodeURIComponent(text)}`);
        try {
          expect(
            await until(visit.page, "document.querySelector('.dh-doc .chart svg rect[data-key]') !== null", 20_000),
          ).toBe(true);
          const glide = moved(await watch(visit.page));
          expect(glide).toHaveLength(3);
          for (const bar of glide) {
            expect(bar.between).toBeGreaterThanOrEqual(3);
            expect(bar).toMatchObject({ faint: false, twice: false });
          }
        } finally {
          await visit.close();
        }
        // What Ferretry's own Motion, Reduced, writes on the page (`shell/context.tsx`).
        const still = await open(`text=${encodeURIComponent(text)}`, {
          init: "new MutationObserver((_, seen) => { if (document.documentElement) { document.documentElement.dataset.dhMotion = 'off'; seen.disconnect(); } }).observe(document, { childList: true })",
        });
        try {
          expect(
            await until(still.page, "document.querySelector('.dh-doc .chart svg rect[data-key]') !== null", 20_000),
          ).toBe(true);
          expect(moved(await watch(still.page)).map(bar => bar.between)).toEqual([0, 0, 0]);
        } finally {
          await still.close();
        }
      }, 60_000);
    });

    only('handled', 'many charts in one answer (phone)', () => {
      const FENCE = '`'.repeat(3);
      const chart = (kind: string, name: string): string =>
        `${FENCE}chart\nkind: ${kind}\ntitle: ${name}\nx: [Mon, Tue, Wed, Thu, Fri, Sat, Sun]\nseries:\n  - { name: Roses, data: [12, 4, 8, 9, 3, 5, 7] }\n  - { name: Herbs, data: [2, 6, 3, 1, 8, 4, 2] }\n${FENCE}`;
      const KINDS = ['bar', 'line', 'area', 'pie', 'bar', 'line', 'radar', 'doughnut'];
      const text = KINDS.map((kind, at) => `Bed ${String(at)}.\n\n${chart(kind, `Water ${String(at)}`)}`).join('\n\n');

      it('are all drawn without a press on a phone four times slower than this computer, scrolled through at once', async () => {
        const visit = await open('text=');
        try {
          const phone = await visit.page.context().newCDPSession(visit.page);
          await phone.send('Emulation.setCPUThrottlingRate', { rate: 4 });
          await visit.page.evaluate(
            said => (window as unknown as { fyStream: (text: string) => void }).fyStream(said),
            text,
          );
          expect(
            await until(
              visit.page,
              "document.querySelectorAll('.fy-hm-drawing-far, .dh-doc .chart').length === 8",
              30_000,
            ),
          ).toBe(true);
          // The answer stands at its end; a finger takes it to its start in about a second.
          const far = await visit.page.evaluate(() => document.querySelector('.fy-transcript')?.scrollHeight ?? 0);
          await phone.send('Input.synthesizeScrollGesture', { x: 195, y: 700, yDistance: far, speed: 4_000 });
          const drawn = await until(visit.page, "document.querySelectorAll('.dh-doc .chart svg').length >= 8", 20_000);
          const left = await visit.page.evaluate(
            () => document.querySelectorAll('.fy-hm-drawing-far, [data-fy-heavy]').length,
          );
          expect({ drawn, left }).toEqual({ drawn: true, left: 0 });
          await expectClean(visit, 'eight charts');
        } finally {
          await visit.close();
        }
      }, 90_000);
    });

    only('above', 'a chart above what a person reads', () => {
      const FENCE = '`'.repeat(3);
      const lines = (from: number): string =>
        Array.from({ length: 90 }, (_, at) => `Line ${String(from + at)} about the garden and its beds.`).join('\n\n');
      const CHART = `${FENCE}chart\nkind: bar\ntitle: Water\nx: [North, East, South]\nseries:\n  - { name: Beds, data: [3, 1, 2] }\n${FENCE}`;
      const TABS = `:::tabs\n#### One\n${CHART}\n#### Two\n${CHART}\n:::`;
      const COLUMNS = `:::columns\n### One\n${CHART}\n---\n### Two\n${CHART}\n:::`;
      /** Where the first line under the chart stands. */
      const LINE =
        "Math.round([...document.querySelectorAll('.dh-doc p')].find(p => p.textContent.startsWith('Line 200 ')).getBoundingClientRect().top)";
      const PLACE = '.fy-hm-drawing-far';

      /** Nothing waits to be drawn any more; what stands in a closed tab does not count. */
      const DRAWN = `[...document.querySelectorAll('${PLACE}')].every(place => place.getClientRects().length === 0)`;
      /** The box the text is scrolled in. */
      const BOX = `(() => {
        let box = document.querySelector('.dh-doc');
        while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
        return box;
      })()`;

      it('two in columns are left alone on a page that holds no line while it is put back to its place', async () => {
        const visit = await open('text=');
        try {
          const { page } = visit;
          await page.setViewportSize(PHONE.viewport);
          await page.evaluate(
            said => (window as unknown as { fyStream: (text: string) => void }).fyStream(said),
            `${lines(100)}\n\n${COLUMNS}\n\n${lines(200)}`,
          );
          expect(
            await until(
              page,
              "[...document.querySelectorAll('.dh-doc p')].some(p => p.textContent.startsWith('Line 289 '))",
              20_000,
            ),
          ).toBe(true);
          expect(await until(page, `document.querySelectorAll('${PLACE}').length === 2`, 20_000)).toBe(true);
          const before = (await page.evaluate(
            `(() => { const box = ${BOX}; box.style.overflowAnchor = 'none'; return Math.round(box.scrollTop); })()`,
          )) as number;
          const way = ((await page.evaluate(LINE)) as number) + 50;
          await page.mouse.move(195, 400);
          await page.mouse.wheel(0, way);
          expect(
            await until(page, `${DRAWN} && document.querySelectorAll('.dh-doc .chart svg').length >= 2`, 20_000),
          ).toBe(true);
          await page.waitForTimeout(300);
          expect(await page.evaluate(`Math.round(${BOX}.scrollTop)`)).toBeWithin(before + way - 1, before + way + 2);
        } finally {
          await visit.close();
        }
      }, 60_000);

      for (const [name, size, to, above] of [
        ['a phone, the chart just out of sight', PHONE.viewport, -40, CHART],
        ['a phone, its foot in sight', PHONE.viewport, 160, CHART],
        ['a wide window, its foot in sight', { width: 1280, height: 800 }, 160, CHART],
        ['a phone, one in tabs and one as it is', PHONE.viewport, 160, `${TABS}\n\n${CHART}`],
        // Columns are a size container: in there the browser does not hold the line by itself.
        ['a phone, two in columns, the last one’s foot in sight', PHONE.viewport, 160, COLUMNS],
        ['a wide window, two in columns, their foot in sight', { width: 1280, height: 800 }, 160, COLUMNS],
      ] as const)
        it(`is drawn before it comes into sight, and the line under it goes where the finger takes it (${name})`, async () => {
          const visit = await open('text=');
          try {
            const { page } = visit;
            await page.setViewportSize(size);
            await page.evaluate(
              said => (window as unknown as { fyStream: (text: string) => void }).fyStream(said),
              `${lines(100)}\n\n${above}\n\n${lines(200)}`,
            );
            expect(await until(page, `document.querySelector('${PLACE}') !== null`, 20_000)).toBe(true);
            expect(
              await until(
                page,
                "[...document.querySelectorAll('.dh-doc p')].some(p => p.textContent.startsWith('Line 289 '))",
                20_000,
              ),
            ).toBe(true);
            // Every frame: was the empty place ever in sight?
            await page.evaluate(place => {
              const film = window as unknown as { __empty: number };
              film.__empty = 0;
              const look = (): void => {
                for (const each of document.querySelectorAll(place)) {
                  const box = each.getBoundingClientRect();
                  if (box.bottom > 0 && box.top < window.innerHeight) film.__empty += 1;
                }
                requestAnimationFrame(look);
              };
              look();
            }, PLACE);
            const from = (await page.evaluate(LINE)) as number;
            expect(from).toBeLessThan(-1_000);
            const finger = await page.context().newCDPSession(page);
            await finger.send('Input.synthesizeScrollGesture', { x: 195, y: 400, yDistance: to - from, speed: 6_000 });
            expect(await until(page, "document.querySelector('.dh-doc .chart svg') !== null", 10_000)).toBe(true);
            expect(await until(page, DRAWN, 10_000)).toBe(true);
            await page.waitForTimeout(500);
            const line = (await page.evaluate(LINE)) as number;
            const empty = await page.evaluate(() => (window as unknown as { __empty: number }).__empty);
            expect({ off: Math.abs(line - to) <= 4 ? 0 : line - to, empty }).toEqual({ off: 0, empty: 0 });
          } finally {
            await visit.close();
          }
        }, 60_000);
    });

    only('above', 'a chart just above what stands when a page is opened', () => {
      const FENCE = '`'.repeat(3);
      const lines = (from: number, many: number): string =>
        Array.from({ length: many }, (_, at) => `Line ${String(from + at)} about the garden.`).join('\n\n');
      const text = `${lines(100, 40)}\n\n${FENCE}chart\nkind: bar\nx: [North, East]\nseries:\n  - { name: Beds, data: [3, 1] }\n${FENCE}\n\n${lines(200, 28)}`;

      it('is drawn by itself, and not before the words stand and the page is at rest', async () => {
        const visit = await open('text=');
        try {
          const { page } = visit;
          await page.setViewportSize({ width: 1280, height: 800 });
          const seen = await page.evaluate(
            said =>
              new Promise<{ above: number; after: number }>(tell => {
                let words = 0;
                let above = 0;
                const look = (): void => {
                  const place = document.querySelector('.fy-hm-drawing-far')?.getBoundingClientRect();
                  if (place !== undefined) above = Math.round(place.bottom);
                  const last = [...document.querySelectorAll('.dh-doc p')].at(-1)?.textContent ?? '';
                  if (words === 0 && last.startsWith('Line 227 ')) words = performance.now();
                  const chart = document.querySelector('.dh-doc .chart svg') !== null;
                  if (words > 0 && (chart || performance.now() - words > 5_000))
                    tell({ above, after: chart ? performance.now() - words : Infinity });
                  else requestAnimationFrame(look);
                };
                look();
                (window as unknown as { fyStream: (text: string) => void }).fyStream(said);
              }),
            text,
          );
          expect(seen.above).toBeWithin(-600, 0);
          expect(seen.after).toBeWithin(400, 5_000);
        } finally {
          await visit.close();
        }
      }, 60_000);
    });

    only('handled', 'an interactive part a person used', () => {
      const FENCE = '`'.repeat(3);
      const lines = Array.from({ length: 90 }, (_, at) => `Line ${String(at)} about the garden.`).join('\n\n');
      const text = `${lines}\n\n${FENCE}interactive title="Litres"\n@html\n<button id="more">1</button>\n@script\nmore.onclick = () => { more.textContent = Number(more.textContent) + 1; };\n@fallback\nLitres.\n${FENCE}\n\n${lines}`;
      const PART = "document.querySelector('.dh-doc [data-fy-interactive]')";

      it('keeps what they did when it is scrolled a little past and back, and is ended far away, also in a box that scrolls sideways', async () => {
        const visit = await open('text=');
        try {
          const { page } = visit;
          await page.setViewportSize({ width: 1280, height: 800 });
          await page.addStyleTag({ content: '.fy-hm > * { overflow-x: auto; }' });
          await page.evaluate(said => (window as unknown as { fyStream: (text: string) => void }).fyStream(said), text);
          expect(await until(page, `${PART} !== null && ${PART}.getBoundingClientRect().bottom < -1000`, 20_000)).toBe(
            true,
          );
          const finger = await page.context().newCDPSession(page);
          const bring = async (top: number): Promise<void> => {
            const at = (await page.evaluate(`${PART}.getBoundingClientRect().top`)) as number;
            await finger.send('Input.synthesizeScrollGesture', { x: 640, y: 700, yDistance: top - at, speed: 6_000 });
          };
          await bring(300);
          expect(await until(page, "document.querySelector('.dh-doc iframe[data-ready]') !== null", 20_000)).toBe(true);
          const button = page.frameLocator('.dh-doc iframe').locator('#more');
          await button.click();
          await button.click();
          expect(await button.textContent()).toBe('3');
          await bring(-400);
          await page.waitForTimeout(500);
          expect(await page.evaluate(`${PART}.getBoundingClientRect().bottom < 0`)).toBe(true);
          expect(await page.evaluate(`${PART}.dataset.fyInteractive`)).toBe('runs');
          await bring(300);
          expect(await button.textContent()).toBe('3');
          expect(
            await page.evaluate("getComputedStyle(document.querySelector('.fy-hm').firstElementChild).overflowY"),
          ).toBe('auto');
          await bring(-3_000);
          expect(await until(page, `${PART}.dataset.fyInteractive === 'waits'`, 5_000)).toBe(true);
        } finally {
          await visit.close();
        }
      }, 60_000);
    });

    only('claims', 'the card of a citation in a chat with a composer (phone)', () => {
      const FENCE = '`'.repeat(3);
      const rows = Array.from({ length: 60 }, (_, at) => `Row ${String(at)} says so [@smith2020].`).join('\n\n');
      const text = `${rows}\n\n${FENCE}references\n- id: smith2020\n  author: Smith, Jane\n  title: A study of marks\n  year: 2020\n${FENCE}`;

      it('is whole and on top wherever the mark stands: no ancestor cuts it, and the composer is not over it', async () => {
        const visit = await open(`composer=1&text=${encodeURIComponent(text)}`);
        try {
          const seen = await visit.page.evaluate(() => {
            const list = (document.querySelector('.fy-transcript') as HTMLElement).getBoundingClientRect();
            const marks = [...document.querySelectorAll('.dh-doc .cite-mark')];
            const inView = marks.flatMap((mark, at) => {
              const box = mark.getBoundingClientRect();
              return box.top >= list.top && box.bottom <= list.bottom ? [at] : [];
            });
            return { inView, listBottom: list.bottom, high: window.innerHeight };
          });
          // The conversation ends well above the screen's own bottom, so a card at the bottom lies over the composer.
          expect(seen.high - seen.listBottom).toBeGreaterThan(80);
          expect(seen.inView.length).toBeGreaterThan(4);
          for (const at of [seen.inView[0], seen.inView[Math.floor(seen.inView.length / 2)], seen.inView.at(-1)]) {
            await visit.page
              .locator('.dh-doc .cite-mark')
              .nth(at as number)
              .tap();
            expect(await until(visit.page, "document.querySelector('.cite-card') !== null", 5_000)).toBe(true);
            const card = await visit.page.evaluate(async () => {
              const element = document.querySelector('.cite-card') as HTMLElement;
              await Promise.all(element.getAnimations().map(animation => animation.finished));
              const box = element.getBoundingClientRect();
              const cutBy: string[] = [];
              for (let up = element.parentElement; up !== null; up = up.parentElement) {
                const style = getComputedStyle(up);
                if (
                  style.maskImage !== 'none' ||
                  style.transform !== 'none' ||
                  style.filter !== 'none' ||
                  style.clipPath !== 'none' ||
                  style.contentVisibility === 'auto' ||
                  /paint|strict|content/u.test(style.contain)
                )
                  cutBy.push(up.className);
              }
              const corners = [
                [box.left + 12, box.top + 12],
                [box.right - 12, box.top + 12],
                [box.left + 12, box.bottom - 12],
                [box.right - 12, box.bottom - 12],
              ] as const;
              return {
                cutBy,
                covered: corners.filter(([x, y]) => document.elementFromPoint(x, y)?.closest('.cite-card') !== element),
                inside:
                  box.left >= 0 && box.right <= window.innerWidth && box.top >= 0 && box.bottom <= window.innerHeight,
              };
            });
            expect({ at, ...card }).toEqual({ at, cutBy: [], covered: [], inside: true });
            await visit.page.keyboard.press('Escape');
            expect(await until(visit.page, "document.querySelector('.cite-card') === null", 5_000)).toBe(true);
            const mask = await visit.page.evaluate(
              () => getComputedStyle(document.querySelector('.fy-transcript') as HTMLElement).maskImage,
            );
            expect(mask, 'the fade is back when no card is open').toContain('linear-gradient');
          }
        } finally {
          await visit.close();
        }
      }, 60_000);
    });

    only('claims', 'a message is read in the Durian worker, under the real policy', () => {
      /** Records every animation frame and a 10 ms timer on the MAIN thread, from before the page's own script. */
      const PROBE = `(() => {
    const frames = [];
    let last = performance.now();
    const tick = () => { const now = performance.now(); frames.push(now - last); last = now; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    const timers = [];
    setInterval(() => timers.push(performance.now()), 10);
    window.__probe = { frames, timers };
  })();`;

      /** The time a text has, a tenth of it: the page's own rule runs, and the row does not take ten seconds. */
      const HURRY = `(() => { const set = window.setTimeout; window.setTimeout = (run, ms, ...rest) => set(run, ms === ${String(PARSE_BUDGET_MS)} ? ms / 10 : ms, ...rest); })();`;

      const SLOW_TEXT = '# Slow\n\nFY-SLOW-PARSE and some words.';

      // `it.serial`: it reads the page's own frame and timer gaps, which other pages drawing at the same time would stretch.
      it.serial(
        'ends a parse that never returns: the message is plain text with a note within the budget, and the page never stops',
        async () => {
          const visit = await open('text=', { slow: true, init: PROBE + HURRY });
          try {
            const outcome = await visit.page.evaluate(
              text =>
                new Promise<{ ms: number; reason: string | null; plain: string | null; note: string | null }>(
                  resolve => {
                    // What is measured is what happens from here: the page's own start-up is not the parse's.
                    const probe = (window as unknown as { __probe: { frames: number[]; timers: number[] } }).__probe;
                    probe.frames.length = 0;
                    probe.timers.length = 0;
                    const started = performance.now();
                    (window as unknown as { fyStream: (text: string) => void }).fyStream(text);
                    const look = (): void => {
                      const note = document.querySelector<HTMLElement>('[data-fy-plain-note]');
                      if (note === null) {
                        setTimeout(look, 5);
                        return;
                      }
                      resolve({
                        ms: performance.now() - started,
                        reason: note.getAttribute('data-fy-plain-note'),
                        plain: document.querySelector('pre.fy-hm-plain')?.textContent ?? null,
                        note: note.textContent,
                      });
                    };
                    look();
                  },
                ),
              SLOW_TEXT,
            );
            // The worker is ended at its budget (500 ms here), a second one reads the text once more, and is ended too.
            expect(outcome.ms).toBeLessThan(2_500);
            expect(outcome.ms).toBeGreaterThan(950);
            expect(outcome).toMatchObject({ reason: 'slow', plain: SLOW_TEXT, note: 'shown as plain text' });
            // The main thread never stopped: no frame, and no 10 ms timer, waited a long time for the thread.
            const probe = await visit.page.evaluate(() => {
              const { frames, timers } = (window as unknown as { __probe: { frames: number[]; timers: number[] } })
                .__probe;
              const gaps = timers.slice(1).map((time, index) => time - (timers[index] ?? time));
              return {
                frames: frames.length,
                worstFrame: Math.max(...frames),
                timers: timers.length,
                worstTimer: Math.max(...gaps),
              };
            });
            expect(probe.frames).toBeGreaterThan(5);
            expect(probe.worstFrame).toBeLessThan(250);
            expect(probe.worstTimer).toBeLessThan(250);
            expect(await visit.report()).toEqual({ csp: [], trustedTypes: [], errors: [], foreign: [] });
          } finally {
            await visit.close();
          }
        },
        60_000,
      );
    });
  }
}
