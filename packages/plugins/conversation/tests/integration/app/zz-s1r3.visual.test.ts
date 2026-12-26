/** THROWAWAY (never merged): ROUND 3 website pictures of segments 1 and 2: the two terminals (A11), the diff card (B1) and the chart card (B2).
 *  Real components, made-up data, 390 wide, light + dark, dpr 2, PNG + WebP. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';

const TERM = 'zz-s1r3-term-scene.tsx';
const CHART = 'zz-f12r3-chart-scene.tsx';
const FILES = 'zz-f12r3-files-scene.tsx';
const FILE = 'src/login/form.ts';
/** The picture's width, and the tallest a terminal picture may be (css px). */
const WIDTH = 390;
const TALLEST = 520;

const BASE_CSS = 'html,body{margin:0;padding:0}';
/** The transcript on its own, as tall as its content (no window to scroll in). */
const COLUMN_CSS = `${BASE_CSS}html,body,#root{height:auto;min-height:100%}.scene-chat{box-sizing:border-box;display:flex;flex-direction:column;width:${WIDTH}px}.scene-chat .fy-transcript-shell{flex:0 0 auto;margin:0 auto;max-width:760px;padding:0 16px;width:100%;box-sizing:border-box;min-height:0}.scene-chat .fy-transcript{overflow:visible;-webkit-mask-image:none;mask-image:none}`;

/** Each scene entry: the page styles it is shown with, and whether the hypermedia (Durian) styles go on its page. */
const PAGES: Readonly<Record<string, { readonly css: string; readonly durian: boolean }>> = {
  [TERM]: { css: BASE_CSS, durian: false },
  [CHART]: { css: COLUMN_CSS, durian: true },
  [FILES]: { css: `${BASE_CSS}html,body,#root{height:100%}`, durian: true },
};

interface ChartSpec {
  readonly file: string;
  readonly query: string;
  readonly wait: string;
  readonly vh: number;
  readonly start: string;
  readonly startPad: number;
  readonly end: string;
  readonly endPad: number;
  readonly settle: number;
}

// The week chart in a chat answer (million tokens, Monday to Thursday): 12 px of air above the first row and under the legend.
const CHART_SPEC: ChartSpec = {
  file: 'f12r3-chart',
  query: 'x=1',
  wait: '[data-fy-render-chart="drawn"]',
  vh: 440,
  start: '[data-transcript-kind]',
  startPad: 12,
  end: '.fy-render-chart-legend',
  endPad: 12,
  settle: 2000,
};

let browser: Browser;
let durian = '';
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
const built = new Map<string, { css: string; js: string }>();
const buildErrors = new Map<string, string>();

const durianCss = async (): Promise<string> => {
  try {
    const root = dirname(createRequire(join(packageRoot, '../../../package.json')).resolve('durian-hypermedia/package.json'));
    const { buildCss } = (await import(join(root, 'scripts/build-css.ts'))) as { buildCss: () => string };
    return buildCss();
  } catch (error) {
    console.log(`DURIAN CSS MISSING: ${String(error)}`);
    return '';
  }
};

const ENTRIES = [TERM, CHART, FILES];

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  durian = await durianCss();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-r3-'));
  for (const entry of ENTRIES) {
    const out = join(directory, entry.replace(/\.tsx$/u, ''));
    const child = Bun.spawn([process.execPath, sceneBuilder, '--out', out, '--entry', `fixtures/${entry}`], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) {
      buildErrors.set(entry, `build failed ${code}\n${stderr.slice(-1800)}\n${stdout.slice(-800)}`);
      console.log(`BUILD FAILED ${entry}: ${buildErrors.get(entry)}`);
      continue;
    }
    const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
    built.set(entry, { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') });
    console.log(`BUILT ${entry}`);
  }
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const url = new URL(request.url);
      const entry = url.searchParams.get('e') ?? '';
      const one = built.get(entry);
      const page = PAGES[entry];
      if (one === undefined || page === undefined) return new Response('no', { status: 404 });
      if (url.pathname === '/app.js') return new Response(one.js, { headers: { 'content-type': 'text/javascript' } });
      if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${one.css}</style>${page.durian ? `<style>${durian}</style>` : ''}<style>${page.css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js?e=${entry}"></script></body></html>`,
        { headers: { 'content-type': 'text/html' } },
      );
    },
  });
}, 600_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

/** The width and height (in pixels) written in a PNG's header. */
const pngSize = (png: Buffer): { readonly w: number; readonly h: number } => ({ w: png.readUInt32BE(16), h: png.readUInt32BE(20) });

/** Writes the PNG and its WebP twin (quality 0.92, converted in a page's canvas) and says its size. */
const save = async (page: Page, file: string, png: Buffer, errors: readonly string[]): Promise<void> => {
  await writeFile(join(OUT, `${file}.png`), png);
  const conv = await page.context().newPage();
  const b64 = await conv.evaluate(async (data: string) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d')?.drawImage(img, 0, 0);
    return c.toDataURL('image/webp', 0.92).split(',')[1] as string;
  }, png.toString('base64'));
  await conv.close();
  const webp = Buffer.from(b64, 'base64');
  await writeFile(join(OUT, `${file}.webp`), webp);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const { w, h } = pngSize(png);
  console.log(`SHOT ${file} css ${Math.round(w / 2)}x${Math.round(h / 2)} png ${w}x${h}; webp ${webp.length} B; errors ${errors.length}; overflow-x ${overflow}${errors.length > 0 ? ` :: ${errors.slice(0, 3).join(' | ')}` : ''}`);
};

interface Open {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly errors: string[];
}

/** A phone window on one scene (touch, as a phone: the terminals as round 1 took them, with a mouse). Nothing leaves this page: only the scene's own files load. */
const open = async (entry: string, query: string, scheme: 'light' | 'dark', vh: number, touch = true): Promise<Open> => {
  const one = built.get(entry);
  if (one === undefined) throw new Error(buildErrors.get(entry));
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: vh },
    colorScheme: scheme,
    deviceScaleFactor: 2,
    ...(touch ? { hasTouch: true, isMobile: true } : {}),
    reducedMotion: 'no-preference',
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (new URL(url).origin === origin || url.startsWith('data:') || url.startsWith('blob:')) return await route.continue();
    return await route.abort();
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(`${origin}/?e=${entry}&theme=studio-${scheme}&${query}`);
  return { context, page, errors };
};

/** Let every running animation reach its end state, and take the focus off anything (no focus-only stamp). */
const settle = async (page: Page, ms: number): Promise<void> => {
  await page.waitForTimeout(ms);
  await page.evaluate(() => {
    document.getAnimations().forEach(animation => {
      try {
        animation.finish();
      } catch {
        /* an endless one */
      }
    });
    (document.activeElement as HTMLElement | null)?.blur?.();
  });
  await page.waitForTimeout(300);
};

/** Shrink #shot to its content (no blank tail): the last drawn leaf, plus a little air. */
const fitShot = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const shot = document.getElementById('shot') as HTMLElement;
    const top = shot.getBoundingClientRect().top;
    let bottom = 0;
    shot.querySelectorAll('*').forEach(el => {
      if (el.children.length > 0 && !(el.textContent ?? '').trim()) return;
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.width > 0 && (el.children.length === 0 || el.matches('.kt-fs-diff-line,.kt-fs-row'))) bottom = Math.max(bottom, r.bottom);
    });
    shot.style.height = `${Math.ceil(bottom - top + 14)}px`;
  });
  await page.waitForTimeout(300);
};

describe('s1r3: the two terminals, 30 columns, text of at least 13 css px', () => {
  for (const harness of ['claude', 'codex'] as const)
    for (const scheme of ['light', 'dark'] as const)
      it(`term ${harness} ${scheme}`, async () => {
        const { context, page, errors } = await open(TERM, `piece=term-${harness}&z=1.2`, scheme, 900, false);
        try {
          await page.waitForSelector('[data-piece] pre[data-terminal-fit-px]', { timeout: 45_000 });
          await page.waitForFunction(() => (document.querySelector('[data-piece] pre')?.textContent ?? '').includes('tests pass.'), undefined, { timeout: 30_000 });
          await page.evaluate(() => document.fonts.ready);
          await settle(page, 1500);
          const laidOut = await page.evaluate(() => {
            const piece = document.querySelector<HTMLElement>('[data-piece]');
            if (piece === null) throw new Error('no [data-piece]');
            const zoom = Number(getComputedStyle(piece).zoom) || Number(piece.dataset.zoom) || 1;
            return { inner: piece.getBoundingClientRect().height / zoom, zoom };
          });
          // The largest enlargement that keeps the picture at most 520 css px tall.
          const z = Math.min(laidOut.zoom, Math.floor((TALLEST / laidOut.inner) * 1000) / 1000);
          await page.evaluate(
            (zoom: number) => {
              const piece = document.querySelector<HTMLElement>('[data-piece]');
              if (piece === null) return;
              piece.style.zoom = String(zoom);
              piece.style.width = `${390 / zoom}px`;
            },
            z,
          );
          await page.waitForTimeout(600);
          const read = await page.evaluate(() => {
            const piece = document.querySelector<HTMLElement>('[data-piece]');
            const pre = piece?.querySelector('pre') ?? null;
            const scroller = piece?.querySelector<HTMLElement>('[data-testid="terminal-snapshot-scroller"]') ?? null;
            if (piece === null || pre === null) throw new Error('no pane');
            const zoom = Number(getComputedStyle(piece).zoom) || 1;
            const text = pre.textContent ?? '';
            const lines = text.split('\n');
            const localFont = Number.parseFloat(getComputedStyle(pre).fontSize);
            const box = piece.getBoundingClientRect();
            return {
              zoom,
              localFont,
              textPx: localFont * zoom,
              fitPx: pre.getAttribute('data-terminal-fit-px') ?? '',
              mode: document.querySelector('[data-terminal-fit]')?.textContent ?? '',
              rows: lines.length,
              widest: Math.max(...lines.map(line => [...line.trimEnd()].length)),
              over: lines.filter(line => [...line.trimEnd()].length > 30).length,
              scrolls: scroller === null ? true : scroller.scrollWidth > scroller.clientWidth || scroller.scrollHeight > scroller.clientHeight,
              css: { w: box.width, h: box.height },
              lines,
            };
          });
          const png = await page.locator('[data-piece]').screenshot();
          await save(page, `s1r3-term-${harness}-390-${scheme}`, png, errors);
          console.log(
            `TERM ${harness} ${scheme}: ${read.rows} rows, widest ${read.widest} columns (${read.over} over 30); the real pane fits its text at ${read.fitPx} px ("${read.mode}"), the picture enlarges it ${read.zoom}x: text ${read.textPx.toFixed(2)} css px; picture ${read.css.w.toFixed(1)} x ${read.css.h.toFixed(1)} css px; scrolls: ${read.scrolls}`,
          );
          console.log(`TERM-LINES ${harness} ${scheme}: ${read.lines.map(line => `[${[...line].length}]${line}`).join(' ⏎ ')}`);
          expect(read.mode).toBe('Fit');
          expect(read.fitPx).toBe('12');
          expect(read.rows).toBe(21);
          expect(read.widest).toBeLessThanOrEqual(30);
          expect(read.textPx).toBeGreaterThanOrEqual(13);
          expect(read.css.w).toBeGreaterThanOrEqual(WIDTH - 0.5);
          expect(read.css.h).toBeLessThanOrEqual(TALLEST + 0.5);
          expect(read.scrolls).toBe(false);
          // The capture is rounded up to a whole device pixel: 519.2 css px is a 1040 px PNG.
          expect(pngSize(png).h - read.css.h * 2).toBeGreaterThanOrEqual(0);
          expect(pngSize(png).h - read.css.h * 2).toBeLessThanOrEqual(2);
          expect(errors).toEqual([]);
        } catch (error) {
          console.log(`FAIL term ${harness} ${scheme}: ${String(error).slice(0, 600)} | errors=${errors.slice(0, 3).join(' | ').slice(0, 700)}`);
          await page.screenshot({ path: join(OUT, `FAIL-s1r3-term-${harness}-390-${scheme}.png`), fullPage: true }).catch(() => undefined);
          throw error;
        } finally {
          await context.close();
        }
      }, 150_000);
});

describe('f12r3: the chart card, four bars (Monday to Thursday)', () => {
  const spec = CHART_SPEC;
  for (const scheme of ['light', 'dark'] as const)
    it(`${spec.file} ${scheme}`, async () => {
      const { context, page, errors } = await open(CHART, spec.query, scheme, spec.vh);
      try {
        await page.waitForSelector(spec.wait, { timeout: 45_000 });
        await page.evaluate(() => document.fonts.ready);
        await settle(page, spec.settle);
        const shot = await page.locator('[data-shot]').first().boundingBox();
        if (shot === null) throw new Error('no [data-shot] frame');
        const a = await page.locator(spec.start).first().boundingBox();
        if (a === null) throw new Error(`no start element ${spec.start}`);
        const b = await page.locator(spec.end).first().boundingBox();
        if (b === null) throw new Error(`no end element ${spec.end}`);
        let top = Math.floor(a.y - spec.startPad);
        if (top < 0) top = 0;
        const clip = { x: 0, y: top, width: WIDTH, height: Math.ceil(b.y + b.height + spec.endPad - top) };
        const taller = await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 1);
        const png = await page.screenshot({ clip, ...(taller !== true ? {} : { fullPage: true }) });
        await save(page, `${spec.file}-390-${scheme}`, png, errors);
        console.log(
          `CHART ${scheme}: first row top ${a.y.toFixed(1)}, legend bottom ${(b.y + b.height).toFixed(1)}; air above ${spec.startPad} px, under ${spec.endPad} px; legend "${await page.evaluate(() => (document.querySelector('.fy-render-chart-legend')?.textContent ?? '').replace(/\s+/gu, ' ').trim())}"`,
        );
        expect(errors).toEqual([]);
      } catch (error) {
        console.log(`FAIL ${spec.file} ${scheme}: ${String(error).slice(0, 600)} | errors=${errors.slice(0, 3).join(' | ').slice(0, 700)}`);
        await page.screenshot({ path: join(OUT, `FAIL-${spec.file}-390-${scheme}.png`), fullPage: true }).catch(() => undefined);
        throw error;
      } finally {
        await context.close();
      }
    }, 150_000);
});

describe('f12r3: the git diff in the Files tab, the same code as the chat scene', () => {
  for (const scheme of ['light', 'dark'] as const)
    it(`diff ${scheme}`, async () => {
      const { context, page, errors } = await open(FILES, `w=${WIDTH}&h=640`, scheme, 760);
      try {
        // A person's way in: the folder, the folder, the file; then the diff switch of the open file.
        for (const [label, next] of [['Open folder src', 'Open folder login'], [`Open folder login`, 'Open file form.ts'], ['Open file form.ts', `Show git diff for ${FILE}`]] as const) {
          await page.waitForSelector(`[aria-label^="${label}"]`, { timeout: 45_000 });
          await page.locator(`[aria-label^="${label}"]`).first().click();
          await page.waitForTimeout(350);
          await page.waitForSelector(`[aria-label^="${next}"]`, { timeout: 30_000 });
        }
        await page.locator(`[aria-label^="Show git diff for ${FILE}"]`).first().click();
        await page.waitForSelector('.kt-fs-diff-line', { timeout: 30_000 });
        await page.evaluate(() => document.fonts.ready);
        await settle(page, 1500);
        await fitShot(page);
        const read = await page.evaluate(() => {
          const shot = document.getElementById('shot') as HTMLElement;
          const box = shot.getBoundingClientRect();
          const lines = [...document.querySelectorAll('.kt-fs-diff-line')].map(line => {
            const text = line.querySelector('.kt-fs-diff-text');
            // Where the WORDS start and end: the text box stretches to the row's edge, so the inline boxes are read instead.
            const range = document.createRange();
            const boxes = text === null ? [] : (range.selectNodeContents(text), [...range.getClientRects()]);
            return {
              kind: line.getAttribute('data-kind') ?? '?',
              text: text?.textContent ?? '',
              nums: [...line.querySelectorAll('.kt-fs-gutter')].map(gutter => gutter.textContent ?? ''),
              left: boxes.length === 0 ? 0 : Math.min(...boxes.map(rect => rect.left)),
              right: boxes.length === 0 ? 0 : Math.max(...boxes.map(rect => rect.right)),
              scrolls: text === null ? false : text.scrollWidth > text.clientWidth,
            };
          });
          const last = document.querySelector('.kt-fs-code');
          return {
            left: box.left,
            right: box.right,
            title: document.querySelector('.kt-fs-title')?.textContent ?? '',
            tab: document.querySelector('.kt-fs-tab[data-active] .kt-fs-tab-open')?.textContent ?? '',
            lines,
            codeScrolls: last === null ? false : last.scrollWidth > last.clientWidth,
          };
        });
        const header = read.lines.find(line => line.text.startsWith('@@'))?.text.trim() ?? '(no hunk header)';
        const oldNumbers = read.lines.map(line => line.nums[0]?.trim() ?? '').filter(text => text !== '');
        const newNumbers = read.lines.map(line => line.nums[1]?.trim() ?? '').filter(text => text !== '');
        const widest = Math.max(...read.lines.map(line => line.right));
        const widestText = read.lines.find(line => line.right === widest)?.text ?? '';
        const codeScrolls = read.lines.some(line => line.scrolls) || read.codeScrolls;
        console.log(`DIFF ${scheme}: title "${read.title.trim()}" tab "${read.tab.trim()}"; shot ${Math.round(read.left)}..${Math.round(read.right)}; header "${header}"; rows ${read.lines.length}; old numbers [${oldNumbers.join(',')}] (${oldNumbers.length}); new numbers [${newNumbers.join(',')}] (${newNumbers.length}); widest line "${widestText.trim()}" (${widestText.trim().length} characters) is drawn to ${widest.toFixed(1)} of ${read.right.toFixed(1)} (${(read.right - widest).toFixed(1)} css px free before the picture's right edge); any line scrolled ${codeScrolls}`);
        console.log(`DIFF-LINES ${scheme}: ${read.lines.map(line => `[${line.kind}|${line.nums.join('|')}|${line.right.toFixed(0)}]${line.text}`).join(' ‖ ')}`);
        const shot = page.locator('#shot');
        const box = await shot.boundingBox();
        await save(page, `f12r3-diff-view-390-${scheme}`, await shot.screenshot(), errors);
        expect(read.title.trim()).toBe(`@${FILE}`);
        expect(header).toBe('@@ -12,5 +12,5 @@');
        expect(oldNumbers).toEqual(['12', '13', '14', '15', '16']);
        expect(newNumbers).toEqual(['12', '13', '14', '15', '16']);
        // The four changed lines, word for word the chat scene's (the first and last space are the diff's own markers).
        expect(read.lines.filter(line => line.kind === 'del').map(line => line.text.trim())).toEqual(['send(email, pass);', 'if (!email) fail();']);
        expect(read.lines.filter(line => line.kind === 'add').map(line => line.text.trim())).toEqual(['if (!email) return fail();', 'send(email, pass);']);
        // No line touches the right edge: every line ends at least 12 px inside the picture.
        expect(read.right - widest).toBeGreaterThanOrEqual(12);
        expect(codeScrolls).toBe(false);
        expect(box?.width).toBe(WIDTH);
        expect(errors).toEqual([]);
      } catch (error) {
        console.log(`FAIL diff ${scheme}: ${String(error).slice(0, 600)} | errors=${errors.slice(0, 3).join(' | ').slice(0, 700)}`);
        await page.screenshot({ path: join(OUT, `FAIL-f12r3-diff-view-390-${scheme}.png`), fullPage: true }).catch(() => undefined);
        throw error;
      } finally {
        await context.close();
      }
    }, 150_000);
});
