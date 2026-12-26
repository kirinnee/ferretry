/** THROWAWAY (never merged): pictures of real app pieces for the website, made-up data. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

type Piece = { name: string; query: string; selector: string; widths: readonly number[]; height?: number; prep?: (page: Page, w: number) => Promise<void> };
const ENTRY = 'fixtures/zz-site-s7-scene.tsx';
const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
let browser: Browser; let directory = ''; let server: ReturnType<typeof Bun.serve> | undefined;
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', ENTRY], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`build failed ${code}\n${stderr}\n${stdout}`);
  const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(m.css, 'utf8'); const js = await readFile(m.js, 'utf8');
  await mkdir(OUT, { recursive: true });
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => { const p = new URL(r.url).pathname; if (p === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } }); if (p === '/favicon.ico') return new Response(null, { status: 204 }); if (p === '/') return new Response(page, { headers: { 'content-type': 'text/html' } }); return new Response('no', { status: 404 }); } });
}, 240_000);
afterAll(async () => { server?.stop(true); if (directory) await rm(directory, { force: true, recursive: true }); });

const saveBoth = async (ctx: BrowserContext, base: string, png: Buffer): Promise<void> => {
  await Bun.write(`${base}.png`, png);
  const conv = await ctx.newPage();
  try {
    const b64 = await conv.evaluate(async (data: string) => { const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode(); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d')!.drawImage(img, 0, 0); return c.toDataURL('image/webp', 0.92).split(',')[1]; }, png.toString('base64'));
    await Bun.write(`${base}.webp`, Buffer.from(b64 as string, 'base64'));
  } finally { await conv.close(); }
};

const PIECES: readonly Piece[] = [
  { name: 's7-main-signed-install', query: 'piece=review-mcp', selector: '[data-registry-sheet="public-install"]', widths: [390, 1280] },
  { name: 's7-feat1-share-link', query: 'piece=make-link', selector: '[data-registry-sheet]', widths: [390],
    prep: async page => { await page.locator('[data-download-make]').click(); await page.waitForSelector('[data-download-qr] svg'); } },
  { name: 's7-feat2-every-file', query: 'piece=review-skill', selector: '[data-review-body]', widths: [390] },
  { name: 's7-feat3-signed-by', query: 'piece=origin-skill', selector: '[data-registry-sheet="link-install"]', widths: [390] },
  { name: 's7-feat4-secrets-stay-home', query: 'piece=review-mcp', selector: '[data-registry-secrets]', widths: [390],
    prep: async page => { try { const cb = page.locator('[data-registry-secrets] [role="combobox"]').first(); await cb.click(); await page.locator('[role="option"]').first().click(); await page.waitForTimeout(300); } catch (e) { console.log('SECRETPICK failed ' + String(e).slice(0, 120)); } } },
  { name: 's7-feat5-make-link-review', query: 'piece=make-link', selector: '[data-registry-sheet]', widths: [390] },
];

describe('site pieces', () => {
  for (const piece of PIECES)
    for (const w of piece.widths)
      for (const scheme of ['light', 'dark'] as const)
        it(`${piece.name} ${w} ${scheme}`, async () => {
          const touch = w < 600;
          const ctx = await browser.newContext({ viewport: { width: w, height: piece.height ?? (touch ? 1800 : 1500) }, colorScheme: scheme, deviceScaleFactor: 2, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
          try {
            const page = await ctx.newPage();
            const errors: string[] = [];
            page.on('pageerror', e => errors.push(String(e)));
            page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
            await page.goto(`${server?.url.origin}/?theme=studio-${scheme}&${piece.query}`);
            await page.waitForSelector(piece.selector, { timeout: 20_000 });
            if (piece.prep) await piece.prep(page, w);
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(800);
            const box = await page.locator(piece.selector).first().boundingBox();
            await saveBoth(ctx, join(OUT, `${piece.name}-${w}-${scheme}`), await page.locator(piece.selector).first().screenshot());
            console.log(`SIZE ${piece.name} ${w} ${scheme} css ${Math.round(box?.width ?? 0)}x${Math.round(box?.height ?? 0)} overflow-x ${await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)} errors ${errors.length} ${errors.slice(0, 2).join(' | ').slice(0, 200)}`);
            expect(errors).toEqual([]);
          } finally { await ctx.close(); }
        }, 120_000);
});
