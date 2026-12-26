/** THROWAWAY (never merged): ROUND 2 website picture: the Warden page, RULES ONLY, whose numbers add up (Flagged 4 = Moved 2 + Asked you 1 + Cleared 1). Real component, made-up data, 390 wide, light + dark, dpr 2, PNG + WebP. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const ENTRY = 'zz-f12r2-warden-scene.tsx';
const FILE = 'f12-warden-r2';
const BASE_CSS = 'html,body{margin:0;padding:0}';
/** The five tiles as the page must print them today (label, value). */
const WANT: Readonly<Record<string, string>> = { Flagged: '4', Moved: '2', Cleared: '1', Stopped: '0', 'Asked you': '1' };

let browser: Browser;
let durian = '';
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
let built: { css: string; js: string } | undefined;
let buildError = '';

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
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-f12r2w-'));
  const out = join(directory, 'warden');
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', out, '--entry', `fixtures/${ENTRY}`], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) {
    buildError = `build failed ${code}\n${stderr.slice(-1800)}\n${stdout.slice(-800)}`;
    console.log(`BUILD FAILED ${ENTRY}: ${buildError}`);
  } else {
    const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
    built = { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
    console.log(`BUILT ${ENTRY}`);
  }
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const url = new URL(request.url);
      if (built === undefined) return new Response('no', { status: 404 });
      if (url.pathname === '/app.js') return new Response(built.js, { headers: { 'content-type': 'text/javascript' } });
      if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${built.css}</style><style>${durian}</style><style>${BASE_CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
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

/** Writes the PNG and its WebP twin (quality 0.92, converted in a page's canvas). */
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

describe('f12r2: the Warden, rules only', () => {
  for (const scheme of ['light', 'dark'] as const)
    it(`${FILE} ${scheme}`, async () => {
      if (built === undefined) throw new Error(buildError);
      const context = await browser.newContext({ viewport: { width: 390, height: 1000 }, colorScheme: scheme, deviceScaleFactor: 2, reducedMotion: 'no-preference' });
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
        // `hide=1` hides the small third line of each tile (see the scene); the page still says "Rules only".
        await page.goto(`${origin}/?theme=studio-${scheme}&piece=overview&hide=1`);
        await page.waitForSelector('[data-warden-tiles]', { timeout: 45_000 });
        await page.evaluate(() => document.fonts.ready);
        await settle(page, 1500);
        // The label and the value of each tile (the small third line is hidden by the scene's rule and is not looked at here).
        const tiles = await page.evaluate(() =>
          [...document.querySelectorAll('[data-warden-tiles] [data-stat]')].map(stat => {
            const lines = [...stat.children].slice(0, 2).map(el => (el.textContent ?? '').replace(/\s+/gu, ' ').trim());
            return lines.join(' = ');
          }),
        );
        // The words DRAWN in the picture, and only those: every text node of the page whose line lies at or above the end of the tiles
        // (what is hidden has no box and what sits lower, the per-day chart, is not in the picture).
        const words = await page.evaluate(() => {
          const shot = document.querySelector('[data-shot]');
          const limit = (document.querySelector('[data-warden-tiles]')?.getBoundingClientRect().bottom ?? 0) + 1;
          if (shot === null) return '';
          const walker = document.createTreeWalker(shot, NodeFilter.SHOW_TEXT);
          const parts: string[] = [];
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const range = document.createRange();
            range.selectNodeContents(node);
            const first = range.getClientRects()[0];
            if (first === undefined || first.bottom > limit) continue;
            parts.push(node.textContent ?? '');
          }
          return parts.join(' ').replace(/\s+/gu, ' ').trim();
        });
        const shot = await page.locator('[data-shot]').first().boundingBox();
        const end = await page.locator('[data-warden-tiles]').first().boundingBox();
        if (shot === null || end === null) throw new Error('no frame or tiles');
        // The page from its title to the end of the counter block: a whole section, nothing under it.
        const top = Math.max(0, Math.floor(shot.y));
        const clip = { x: 0, y: top, width: 390, height: Math.ceil(Math.min(shot.y + shot.height, end.y + end.height + 8) - top) };
        const png = await page.screenshot({ clip });
        await save(page, `${FILE}-390-${scheme}`, png, errors);
        console.log(`TILES ${scheme}: ${tiles.join(' · ')}`);
        console.log(`WORDS ${scheme}: ${words.slice(0, 420)}`);
        for (const [label, value] of Object.entries(WANT)) expect(tiles.find(tile => tile.startsWith(`${label} =`)) ?? '').toBe(`${label} = ${value}`);
        // The numbers add up: every flag of today has one outcome.
        expect(['4', '2', '1', '0', '1']).toEqual([WANT.Flagged, WANT.Moved, WANT.Cleared, WANT.Stopped, WANT['Asked you']]);
        expect(Number(WANT.Moved) + Number(WANT.Cleared) + Number(WANT.Stopped) + Number(WANT['Asked you'])).toBe(Number(WANT.Flagged));
        expect(words).toContain('Rules only');
        expect(words).not.toMatch(/Jev|LLM investigated|investigat/u);
        expect(errors).toEqual([]);
      } catch (error) {
        console.log(`FAIL ${FILE} ${scheme}: ${String(error).slice(0, 500)}`);
        await page.screenshot({ path: join(OUT, `FAIL-${FILE}-390-${scheme}.png`), fullPage: true }).catch(() => undefined);
        throw error;
      } finally {
        await context.close();
      }
    }, 150_000);
});
