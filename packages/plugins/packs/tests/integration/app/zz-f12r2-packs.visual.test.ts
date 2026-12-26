/** THROWAWAY (never merged): ROUND 2 website pictures of segment 2: the Pack TREE (one moment: nova is reviewing, kai waits, mika is done) and the "Who wrote to whom" list (the same three messages as kai's chat). Real components, made-up data, light + dark, dpr 2, PNG + WebP. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
/** What to run (comma list: tree, messages); empty = both. */
const ONLY = (process.env.FY_ONLY ?? '').split(',').filter(Boolean);
const want = (group: string): boolean => ONLY.length === 0 || ONLY.includes(group);

const TREE = 'zz-f12r2-tree-scene.tsx';
const MESSAGES = 'zz-f12r2-messages-scene.tsx';
const BASE_CSS = 'html,body{margin:0;padding:0}';

/** What each tree card must print, in the component's own words: its model, how it is doing, what it last said. */
const WANT: Readonly<Record<string, string>> = {
  'f-kai': 'Opus 5.6|Waiting|“Waiting for Nova’s review.”',
  'f-nova': 'Opus 5.6|Working|“Reviewing Mika’s tests.”',
  'f-mika': 'gpt-6.2-sol|Waiting|“Tests are in, 14 pass.”',
};
/** What the phone's list must print, newest first: the three messages of kai's chat. */
const WANT_ROWS = ['kai → nova, 10:09', 'mika → kai, 10:09', 'kai → mika, 10:02'];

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

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  durian = await durianCss();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-f12r2p-'));
  for (const entry of [TREE, MESSAGES]) {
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
      // The tree is shown as round 1 showed it (the build's styles alone); the list, as the Pack pieces of round 1 (with the hypermedia styles).
      const extra = entry === TREE ? '<style>html,body{margin:0}</style>' : `<style>${durian}</style><style>${BASE_CSS}</style>`;
      if (one === undefined) return new Response('no', { status: 404 });
      if (url.pathname === '/app.js') return new Response(one.js, { headers: { 'content-type': 'text/javascript' } });
      if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${one.css}</style>${extra}</head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js?e=${entry}"></script></body></html>`,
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

/**
 * Writes the PNG and its WebP twin (quality 0.92, converted in a page's canvas). Also says how many pixels of the PNG carry a little
 * colour and how many carry a lot (the text of a clean picture is grey: a few hundred at most in the two lowest bins).
 */
const save = async (context: BrowserContext, page: Page, file: string, png: Buffer, errors: readonly string[]): Promise<void> => {
  await writeFile(join(OUT, `${file}.png`), png);
  const conv = await context.newPage();
  const made = await conv.evaluate(async (data: string) => {
    const load = async (): Promise<HTMLCanvasElement> => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d')?.drawImage(img, 0, 0);
      return c;
    };
    const c = await load();
    const d = c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data as Uint8ClampedArray;
    const bins = [0, 0, 0, 0, 0, 0];
    const bin = (v: number): number => (v < 4 ? 0 : v < 8 ? 1 : v < 16 ? 2 : v < 32 ? 3 : v < 64 ? 4 : 5);
    for (let k = 0; k < d.length; k += 4) {
      const r = d[k] ?? 0;
      const g = d[k + 1] ?? 0;
      const b = d[k + 2] ?? 0;
      const i = bin(Math.max(r, g, b) - Math.min(r, g, b));
      bins[i] = (bins[i] ?? 0) + 1;
    }
    return { webp: c.toDataURL('image/webp', 0.92).split(',')[1] as string, bins };
  }, png.toString('base64'));
  await conv.close();
  const webp = Buffer.from(made.webp, 'base64');
  await writeFile(join(OUT, `${file}.webp`), webp);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const { w, h } = pngSize(png);
  console.log(`SHOT ${file} css ${Math.round(w / 2)}x${Math.round(h / 2)} png ${w}x${h}; webp ${webp.length} B; errors ${errors.length}; overflow-x ${overflow}; colour spread of the png [0-4,4-8,8-16,16-32,32-64,64+] ${made.bins.join(',')}${errors.length > 0 ? ` :: ${errors.slice(0, 3).join(' | ')}` : ''}`);
};

/** Which font FILES Chrome really drew an element with (said in the hand-over, so it is measured, not guessed). */
const fontsOf = async (context: BrowserContext, page: Page, selector: string): Promise<string> => {
  const cdp = await context.newCDPSession(page);
  try {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument');
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    if (nodeId === 0) return `${selector}: no element`;
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    return `${selector}: ${fonts.map(f => `${f.familyName} x${f.glyphCount}`).join(' + ')}`;
  } finally {
    await cdp.detach();
  }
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

interface Open {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly errors: string[];
}

/** A window on one scene. Nothing leaves this page: only the scene's own files load. */
const open = async (entry: string, query: string, scheme: 'light' | 'dark', size: { readonly w: number; readonly h: number; readonly touch: boolean; readonly dpr?: number }): Promise<Open> => {
  const one = built.get(entry);
  if (one === undefined) throw new Error(buildErrors.get(entry));
  const context = await browser.newContext({
    viewport: { width: size.w, height: size.h },
    colorScheme: scheme,
    deviceScaleFactor: size.dpr ?? 2,
    reducedMotion: 'no-preference',
    ...(size.touch ? { hasTouch: true, isMobile: true } : {}),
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

describe('f12r2: the Pack tree, one moment', () => {
  for (const [w, h, touch] of [[390, 844, true], [1280, 800, false]] as const)
    for (const scheme of ['light', 'dark'] as const)
      it(`tree ${w} ${scheme}`, async () => {
        if (!want('tree')) return;
        const { context, page, errors } = await open(TREE, 'x=1', scheme, { w, h, touch });
        try {
          await page.waitForSelector('[data-pack-canvas] [data-pack-card]', { timeout: 45_000 });
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(700);
          // Every slide-in of a card is over (the end state of each animation, the state a person sees a second later).
          await settle(page, 0);
          const canvas = page.locator('[data-pack-canvas]');
          const box = await canvas.boundingBox();
          // What each card really prints (the component's own words), read off the page.
          const printed = await page.evaluate(() =>
            [...document.querySelectorAll('[data-pack-canvas] [data-pack-card]')].map(card => {
              const clean = (selector: string): string => (card.querySelector(selector)?.textContent ?? '?').replace(/\s+/gu, ' ').trim();
              return `${card.getAttribute('data-pack-card')}=${clean('.fy-tc-model')}|${clean('.fy-pg-state')}|${clean('.fy-tc-said')}|${clean('.fy-tc-cost')}|${clean('.fy-tc-l4')}`;
            }),
          );
          const fixedOrSticky = await page.evaluate(() => [...document.querySelectorAll('[data-pack-canvas] *')].filter(el => ['fixed', 'sticky'].includes(getComputedStyle(el).position)).length);
          const fonts = `${await fontsOf(context, page, '[data-pack-card="f-kai"] .fy-tc-name')} · ${await fontsOf(context, page, '[data-pack-card="f-nova"] .fy-tc-name')} · ${await fontsOf(context, page, '[data-pack-card="f-kai"] .fy-tc-said')} · ${await fontsOf(context, page, '[data-pack-card="f-nova"] .fy-tc-model')}`;
          const png = await canvas.screenshot();
          const { w: pw, h: ph } = pngSize(png);
          await save(context, page, `pack-tree-canvas-${w}-${scheme}`, png, errors);
          console.log(`TREE ${w} ${scheme}: css ${Math.round(box?.width ?? 0)}x${Math.round(box?.height ?? 0)} (as before ${touch ? '358x396' : '884x284'}: ${Math.round(box?.width ?? 0) === (touch ? 358 : 884) && Math.round(box?.height ?? 0) === (touch ? 396 : 284) ? 'SAME' : 'DIFFERENT'}); fixed/sticky inside the canvas ${fixedOrSticky}; png ${pw}x${ph}`);
          console.log(`PRINTED ${w} ${scheme}: ${printed.join(' · ')}`);
          console.log(`FONTS ${w} ${scheme}: ${fonts}`);
          for (const [id, wantText] of Object.entries(WANT)) {
            const line = printed.find(p => p.startsWith(`${id}=`)) ?? '';
            expect(line.slice(0, `${id}=${wantText}`.length)).toBe(`${id}=${wantText}`);
          }
          expect(errors).toEqual([]);
        } catch (error) {
          console.log(`FAIL tree ${w} ${scheme}: ${String(error).slice(0, 600)} | errors=${errors.slice(0, 3).join(' | ').slice(0, 700)}`);
          await page.screenshot({ path: join(OUT, `FAIL-pack-tree-canvas-${w}-${scheme}.png`), fullPage: true }).catch(() => undefined);
          throw error;
        } finally {
          await context.close();
        }
      }, 150_000);
});

describe('f12r2: who wrote to whom', () => {
  for (const scheme of ['light', 'dark'] as const)
    it(`messages ${scheme}`, async () => {
      if (!want('messages')) return;
      const { context, page, errors } = await open(MESSAGES, 'x=1', scheme, { w: 390, h: 1000, touch: true });
      try {
        await page.waitForSelector('[data-pack-messages-toggle]', { timeout: 45_000 });
        await page.evaluate(() => document.fonts.ready);
        // The fold is opened by a press, the way a person opens it.
        await page.locator('[data-pack-messages-toggle]').first().click();
        await page.waitForSelector('[data-pack-messages-list] li', { timeout: 25_000 });
        await settle(page, 1500);
        const read = await page.evaluate(() => ({
          rows: [...document.querySelectorAll('[data-pack-messages-list] li')].map(li => ({
            words: (li.querySelector('.fy-pm-words')?.textContent ?? '').trim(),
            state: (li.querySelector('.fy-pm-state')?.textContent ?? '').trim(),
            outcome: li.getAttribute('data-outcome') ?? '',
          })),
          heading: (document.querySelector('[data-pack-messages] .fy-pm-h')?.textContent ?? '').replace(/\s+/gu, ' ').trim(),
          mark: (document.querySelector('[data-pack-messages-toggle] > span')?.textContent ?? ''),
        }));
        const foldFont = await fontsOf(context, page, '[data-pack-messages-toggle] > span');
        const a = await page.locator('[data-pack-messages] .fy-pm-h').first().boundingBox();
        const b = await page.locator('[data-pack-messages-list]').first().boundingBox();
        if (a === null || b === null) throw new Error('no heading or list');
        // The section whole: from its heading to the end of its last row (the grey small print under it is left out).
        const top = Math.max(0, Math.floor(a.y - 16));
        const clip = { x: 0, y: top, width: 390, height: Math.ceil(b.y + b.height + 3 - top) };
        const png = await page.screenshot({ clip });
        await save(context, page, `f12-messages-r2-390-${scheme}`, png, errors);
        console.log(`MESSAGES ${scheme}: heading "${read.heading}" (fold mark "${read.mark}", drawn by ${foldFont}); rows ${read.rows.map(r => `[${r.outcome}${r.state === '' ? '' : ` ${r.state}`}] ${r.words}`).join(' · ')}`);
        console.log(`ARRIVED-MARK ${scheme}: rows with a state word ${read.rows.filter(r => r.state !== '').length} of ${read.rows.length} (the real list draws the outcome word only when a message did NOT arrive)`);
        expect(read.rows.map(r => r.words)).toEqual(WANT_ROWS);
        expect(read.rows.map(r => r.outcome)).toEqual(['delivered', 'delivered', 'delivered']);
        expect(errors).toEqual([]);
        // A zoomed shot of the heading at six times, to LOOK at the fold mark (not for the page): its own window.
        const zoomed = await open(MESSAGES, 'x=1', scheme, { w: 390, h: 1000, touch: true, dpr: 6 });
        try {
          await zoomed.page.waitForSelector('[data-pack-messages-toggle]', { timeout: 45_000 });
          await zoomed.page.evaluate(() => document.fonts.ready);
          await zoomed.page.locator('[data-pack-messages-toggle]').first().click();
          await zoomed.page.waitForSelector('[data-pack-messages-list] li', { timeout: 25_000 });
          await settle(zoomed.page, 800);
          await save(zoomed.context, zoomed.page, `f12-messages-r2-${scheme}-zoom`, await zoomed.page.locator('[data-pack-messages] .fy-pm-h').first().screenshot(), [...errors, ...zoomed.errors]);
        } finally {
          await zoomed.context.close();
        }
      } catch (error) {
        console.log(`FAIL messages ${scheme}: ${String(error).slice(0, 600)} | errors=${errors.slice(0, 3).join(' | ').slice(0, 700)}`);
        await page.screenshot({ path: join(OUT, `FAIL-f12-messages-r2-390-${scheme}.png`), fullPage: true }).catch(() => undefined);
        throw error;
      } finally {
        await context.close();
      }
    }, 150_000);
});
