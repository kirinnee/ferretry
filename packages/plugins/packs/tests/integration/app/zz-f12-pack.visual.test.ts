/** THROWAWAY (never merged): FINAL website pictures, segments 1 and 2 re-shoots. Real components, made-up data, 390 wide, light + dark, dpr 2, PNG + WebP. */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';

interface Spec {
  readonly entry: string;
  readonly query: string;
  /** The file name: f12-<name>-390-<light|dark>. */
  readonly name: string;
  readonly wait: string;
  readonly vh: number;
  /** The window of the phone (touch); off where the page lays out by width alone. */
  readonly touch?: boolean;
  /** The picture starts at this element (less the frame's padding) instead of at the frame's top. */
  readonly start?: string;
  /** The picture ends at this element's bottom edge (plus the frame's padding): a whole row, never mid-text. */
  readonly end?: string;
  /** End at the PARENT of `end` (a whole row of buttons). */
  readonly endParent?: boolean;
  /** Room before the start row and after the end row (default 8): less than the gap to the next row, so no line is cut. */
  readonly startPad?: number;
  readonly endPad?: number;
  // A zoomed shot of one element (to look at a small detail): its own scale, saved as f12-<name>-<scheme>-zoom.
  readonly dpr?: number;
  readonly element?: string;
  /** The chat page is one window: fit the window to its content, then take the whole window. */
  readonly fit?: 'chat';
  /** Page styles of this scene. */
  readonly css: string;
  readonly settle?: number;
  /** A press, the way a person opens the piece. */
  readonly click?: string;
  readonly afterClickWait?: string;
}

const BASE_CSS = 'html,body{margin:0;padding:0}';
/** The chat page as the app draws it: one window, the log above and the composer at its bottom. */
const CHAT_CSS = `${BASE_CSS}html,body,#root{height:100%}`;
/** The transcript on its own, as tall as its content (no window to scroll in). */
const COLUMN_CSS = `${BASE_CSS}html,body,#root{height:auto;min-height:100%}.scene-chat{box-sizing:border-box;display:flex;flex-direction:column;width:390px}.scene-chat .fy-transcript-shell{flex:0 0 auto;margin:0 auto;max-width:760px;padding:0 16px;width:100%;box-sizing:border-box;min-height:0}.scene-chat .fy-transcript{overflow:visible;-webkit-mask-image:none;mask-image:none}`;

const SPECS: readonly Spec[] = [
  // (3) "How to pick a model": the routing prompt, today's models only. `hide=1` hides two fixed lines of the real card (see the scene).
  { entry: 'zz-f12-pack-scene.tsx', name: 'routing', query: 'piece=routing&hide=1', wait: '[data-routing-card] textarea:not([data-routing-idea])', vh: 1000, end: '[data-routing-card] textarea:not([data-routing-idea])', endPad: 6, css: BASE_CSS },
  { entry: 'zz-f12-pack-scene.tsx', name: 'routing-full', query: 'piece=routing&hide=1', wait: '[data-routing-card] textarea:not([data-routing-idea])', vh: 1000, end: '[data-routing-action="clean-up"]', endParent: true, css: BASE_CSS },
  { entry: 'zz-f12-pack-scene.tsx', name: 'routing-raw', query: 'piece=routing', wait: '[data-routing-card] textarea:not([data-routing-idea])', vh: 1000, end: '[data-routing-card] textarea:not([data-routing-idea])', endPad: 6, css: BASE_CSS },
  // (6) "Who wrote to whom": the real Pack panel's messages, opened the way a person opens it; it ends after the last whole row.
  { entry: 'zz-f12-pack-scene.tsx', name: 'messages', query: 'piece=messages', wait: '[data-pack-messages-toggle]', vh: 1000, touch: true, click: '[data-pack-messages-toggle]', afterClickWait: '[data-pack-messages-list] li', start: '[data-pack-messages] .fy-pm-h', startPad: 16, end: '[data-pack-messages-list]', endPad: 3, css: BASE_CSS },
  // a zoomed look at the heading of the same piece (the fold mark before "WHO WROTE")
  { entry: 'zz-f12-pack-scene.tsx', name: 'messages-zoom', query: 'piece=messages', wait: '[data-pack-messages-toggle]', vh: 1000, touch: true, click: '[data-pack-messages-toggle]', afterClickWait: '[data-pack-messages-list] li', element: '[data-pack-messages] .fy-pm-h', dpr: 6, css: BASE_CSS },
];

let browser: Browser;
let durian = '';
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
const built = new Map<string, { css: string; js: string }>();
const buildErrors = new Map<string, string>();
const pageCss = new Map<string, string>();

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

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  durian = await durianCss();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-f12-'));
  for (const entry of [...new Set(SPECS.map(spec => spec.entry))]) {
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
    pageCss.set(entry, SPECS.find(spec => spec.entry === entry)?.css ?? BASE_CSS);
    console.log(`BUILT ${entry}`);
  }
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const url = new URL(request.url);
      const entry = url.searchParams.get('e') ?? '';
      const one = built.get(entry);
      if (one === undefined) return new Response('no', { status: 404 });
      if (url.pathname === '/app.js') return new Response(one.js, { headers: { 'content-type': 'text/javascript' } });
      if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${one.css}</style><style>${durian}</style><style>${pageCss.get(entry) ?? BASE_CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js?e=${entry}"></script></body></html>`,
        { headers: { 'content-type': 'text/html' } },
      );
    },
  });
}, 600_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

/** Writes the PNG and its WebP twin (quality 0.92), converted in a page's canvas. */
const save = async (page: Page, name: string, png: Buffer, cssW: number, cssH: number, errors: readonly string[]): Promise<void> => {
  await writeFile(join(OUT, `${name}.png`), png);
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
  await writeFile(join(OUT, `${name}.webp`), webp);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  console.log(`SHOT ${name} css ${Math.round(cssW)}x${Math.round(cssH)}; webp ${webp.length} B; errors ${errors.length}; overflow-x ${overflow}${errors.length > 0 ? ` :: ${errors.slice(0, 3).join(' | ')}` : ''}`);
};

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

/** The chat page: grow the window until the log shows its whole content without scrolling, then give the window's box. */
const fitChat = async (page: Page): Promise<{ x: number; y: number; width: number; height: number }> => {
  // The log's own content (not the scroller, which stretches with the window) plus everything under it, down to the composer's end.
  let height = await page.evaluate(() => {
    const content = document.querySelector('.fy-transcript-content')?.getBoundingClientRect().height ?? 0;
    const under = window.innerHeight - (document.querySelector('[data-session-input]')?.getBoundingClientRect().top ?? window.innerHeight);
    return Math.ceil(content + under + 8);
  });
  for (let round = 0; round < 4; round += 1) {
    await page.setViewportSize({ width: 390, height });
    await page.waitForTimeout(450);
    const under = await page.evaluate(() => {
      const scroller = document.querySelector('.fy-transcript');
      return scroller === null ? 0 : scroller.scrollHeight - scroller.clientHeight;
    });
    if (under <= 0) break;
    height += under + 6;
  }
  return { x: 0, y: 0, width: 390, height };
};

describe('f12: final pictures, segments 1 and 2', () => {
  for (const spec of SPECS)
    for (const scheme of ['light', 'dark'] as const)
      it(`${spec.name} ${scheme}`, async () => {
        const one = built.get(spec.entry);
        if (one === undefined) throw new Error(buildErrors.get(spec.entry));
        const context = await browser.newContext({
          viewport: { width: 390, height: spec.vh },
          colorScheme: scheme,
          deviceScaleFactor: spec.dpr ?? 2,
          reducedMotion: 'no-preference',
          ...(spec.touch === true ? { hasTouch: true, isMobile: true } : {}),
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
        try {
          await page.goto(`${origin}/?e=${spec.entry}&theme=studio-${scheme}&${spec.query}`);
          await page.waitForSelector(spec.wait, { timeout: 45_000 });
          await page.evaluate(() => document.fonts.ready);
          if (spec.click !== undefined) {
            await page.locator(spec.click).first().click();
            if (spec.afterClickWait !== undefined) await page.waitForSelector(spec.afterClickWait, { timeout: 25_000 });
          }
          await settle(page, spec.settle ?? 1500);
          if (spec.element !== undefined) {
            await save(page, `f12-${spec.name}-${scheme}-zoom`, await page.locator(spec.element).first().screenshot(), 0, 0, errors);
            return;
          }
          let clip: { x: number; y: number; width: number; height: number };
          if (spec.fit === 'chat') {
            clip = await fitChat(page);
            await page.waitForTimeout(400);
          } else {
            const shot = await page.locator('[data-shot]').first().boundingBox();
            if (shot === null) throw new Error('no [data-shot] frame');
            const pad = 16;
            let top = shot.y;
            let bottom = shot.y + shot.height;
            if (spec.start !== undefined) {
              const a = await page.locator(spec.start).first().boundingBox();
              if (a === null) throw new Error(`no start element ${spec.start}`);
              top = a.y - (spec.startPad ?? 8);
            }
            if (spec.end !== undefined) {
              let last = page.locator(spec.end).first();
              if (spec.endParent === true) last = last.locator('xpath=..');
              const b = await last.boundingBox();
              if (b === null) throw new Error(`no end element ${spec.end}`);
              bottom = Math.min(bottom, b.y + b.height + (spec.endPad ?? 8));
            }
            top = Math.max(0, Math.floor(top));
            clip = { x: 0, y: top, width: 390, height: Math.ceil(bottom - top) };
          }
          const taller = await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 1);
          const png = await page.screenshot({ clip, ...(spec.fit === 'chat' || taller !== true ? {} : { fullPage: true }) });
          await save(page, `f12-${spec.name}-390-${scheme}`, png, clip.width, clip.height, errors);
        } catch (error) {
          const scene = await page.evaluate(() => document.querySelector('[data-scene-error]')?.textContent ?? '').catch(() => '?');
          console.log(`FAIL ${spec.name} ${scheme}: ${String(error).slice(0, 500)} | scene=${scene.slice(0, 700)} | errors=${errors.slice(0, 3).join(' | ').slice(0, 700)}`);
          await page.screenshot({ path: join(OUT, `FAIL-${spec.name}-390-${scheme}.png`), fullPage: true }).catch(() => undefined);
          throw error;
        } finally {
          await context.close();
        }
      }, 150_000);
});
