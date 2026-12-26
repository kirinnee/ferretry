/** THROWAWAY (never merged): pictures of the REAL Pack panel for the website, made-up data. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-pack-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/zz-site-pack-scene.tsx'], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`build failed ${code}\n${stderr}\n${stdout}`);
  const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(m.css, 'utf8');
  const js = await readFile(m.js, 'utf8');
  await mkdir(OUT, { recursive: true });
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => { const p = new URL(r.url).pathname; if (p === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } }); if (p === '/favicon.ico') return new Response(null, { status: 204 }); if (p === '/') return new Response(page, { headers: { 'content-type': 'text/html' } }); return new Response('no', { status: 404 }); } });
}, 240_000);
afterAll(async () => { server?.stop(true); if (directory) await rm(directory, { force: true, recursive: true }); });


/** Writes the PNG and its WebP twin (quality 0.92), converted in a page's canvas. */
const saveBoth = async (ctx: import('playwright-core').BrowserContext, base: string, png: Buffer): Promise<void> => {
  await Bun.write(`${base}.png`, png);
  const conv = await ctx.newPage();
  try {
    const b64 = await conv.evaluate(async (data: string) => { const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode(); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d')!.drawImage(img, 0, 0); return c.toDataURL('image/webp', 0.92).split(',')[1]; }, png.toString('base64'));
    await Bun.write(`${base}.webp`, Buffer.from(b64 as string, 'base64'));
  } finally { await conv.close(); }
};

/** One box that covers every element named, as a clip for page.screenshot. */
const unionClip = async (page: Page, selectors: readonly string[]) => {
  const boxes = await Promise.all(selectors.map(s => page.locator(s).first().boundingBox()));
  const real = boxes.filter((b): b is NonNullable<typeof b> => b !== null);
  const x = Math.min(...real.map(b => b.x));
  const y = Math.min(...real.map(b => b.y));
  const right = Math.max(...real.map(b => b.x + b.width));
  const bottom = Math.max(...real.map(b => b.y + b.height));
  return { x, y, width: right - x, height: bottom - y };
};

describe('site: the real Pack panel', () => {
  for (const [w, h, touch] of [[390, 844, true], [1280, 800, false]] as const)
    for (const scheme of ['light', 'dark'] as const)
      it(`${w} ${scheme}`, async () => {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, deviceScaleFactor: 2, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
        try {
          const page = await ctx.newPage();
          const errors: string[] = [];
          page.on('pageerror', e => errors.push(String(e)));
          page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
          await page.goto(`${server?.url.origin}/?theme=studio-${scheme}`);
          await page.waitForSelector('[data-pack-canvas] [data-pack-card]', { timeout: 20_000 });
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(700);
          await saveBoth(ctx, join(OUT, `pack-tree-canvas-${w}-${scheme}`), await page.locator('[data-pack-canvas]').screenshot());
          const clip = await unionClip(page, ['[data-pack-summary]', '[data-pack-canvas]']);
          await saveBoth(ctx, join(OUT, `pack-tree-${w}-${scheme}`), await page.screenshot({ clip, fullPage: true }));
          // The way a person opens "Who wrote to whom": press its fold.
          await page.locator('[data-pack-messages-toggle]').click();
          await page.waitForSelector(touch ? '[data-pack-messages-list]' : '[data-pack-messages-board]', { timeout: 20_000 });
          await page.waitForTimeout(500);
                    if (touch) await saveBoth(ctx, join(OUT, `pack-talk-diagram-${w}-${scheme}`), await page.locator('[data-pack-messages]').screenshot());
          else {
            const sec = await page.locator('[data-pack-messages]').boundingBox();
            const board = await page.locator('[data-pack-messages-board]').boundingBox();
            if (sec && board) await saveBoth(ctx, join(OUT, `pack-talk-diagram-${w}-${scheme}`), await page.screenshot({ clip: { x: sec.x, y: sec.y, width: Math.min(sec.width, 540), height: board.y + board.height - sec.y + 4 }, fullPage: true }));
          }
          console.log(`SIZE ${w} ${scheme} overflow-x ${await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)} errors ${errors.length}`);
          expect(errors).toEqual([]);
        } finally { await ctx.close(); }
      }, 120_000);
});
