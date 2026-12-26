/** THROWAWAY (never merged): the Pack TREE of segment 2 with today's models. The real tree canvas element only, made-up data, 390 and 1280, light + dark, dpr 2, PNG + WebP. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const ENTRY = 'zz-f12t-tree-scene.tsx';
const NAME = 'f12t-tree-canvas';
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
/** What the real card must print today (shortModel of each model id, pack-model.ts). */
const WANT: Readonly<Record<string, string>> = { 'f-kai': 'Opus 5.6', 'f-nova': 'Sonnet 5.5', 'f-mika': 'gpt-6.2-sol' };

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
let origin = '';
beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-f12t-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', `fixtures/${ENTRY}`], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`build failed ${code}\n${stderr.slice(-2000)}\n${stdout.slice(-800)}`);
  const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(m.css, 'utf8');
  const js = await readFile(m.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => { const p = new URL(r.url).pathname; if (p === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } }); if (p === '/favicon.ico') return new Response(null, { status: 204 }); if (p === '/') return new Response(page, { headers: { 'content-type': 'text/html' } }); return new Response('no', { status: 404 }); } });
  origin = server.url.origin;
}, 240_000);
afterAll(async () => { server?.stop(true); if (directory) await rm(directory, { force: true, recursive: true }); });

/** Writes the PNG and its WebP twin (quality 0.92), converted in a page's canvas. Returns the WebP's bytes. */
const saveBoth = async (ctx: BrowserContext, page: Page, base: string, png: Buffer): Promise<number> => {
  await writeFile(`${base}.png`, png);
  const conv = await ctx.newPage();
  try {
    const b64 = await conv.evaluate(async (data: string) => { const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode(); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d')!.drawImage(img, 0, 0); return c.toDataURL('image/webp', 0.92).split(',')[1]; }, png.toString('base64'));
    const webp = Buffer.from(b64 as string, 'base64');
    await writeFile(`${base}.webp`, webp);
    return webp.length;
  } finally { await conv.close(); }
};

describe('f12t: the Pack tree with today\'s models', () => {
  for (const [w, h, touch] of [[390, 844, true], [1280, 800, false]] as const)
    for (const scheme of ['light', 'dark'] as const)
      it(`${w} ${scheme}`, async () => {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, deviceScaleFactor: 2, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
        // Nothing leaves this page: only the scene's own files load.
        await ctx.route('**/*', async route => { const url = route.request().url(); if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) return await route.continue(); return await route.abort(); });
        const page = await ctx.newPage();
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(String(e)));
        page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
        try {
          await page.goto(`${origin}/?theme=studio-${scheme}`);
          await page.waitForSelector('[data-pack-canvas] [data-pack-card]', { timeout: 20_000 });
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(700);
          // Every slide-in of a card is over (the end state of each animation, the state a person sees a second later).
          await page.evaluate(() => { document.getAnimations().forEach(a => { try { a.finish(); } catch { /* an endless one */ } }); });
          await page.waitForTimeout(300);
          const canvas = page.locator('[data-pack-canvas]');
          const box = await canvas.boundingBox();
          // What each card really prints (the component's own words), read off the page.
          const printed = await page.evaluate(() => [...document.querySelectorAll('[data-pack-canvas] [data-pack-card]')].map(card => `${card.getAttribute('data-pack-card')}=${card.querySelector('.fy-tc-model')?.textContent ?? '?'}`));
          const fixedOrSticky = await page.evaluate(() => [...document.querySelectorAll('[data-pack-canvas] *')].filter(el => { const p = getComputedStyle(el).position; return p === 'fixed' || p === 'sticky'; }).length);
          // Which font FILES Chrome really drew each line of the lead card with (so the hand-over says it measured, not guessed).
          const cdp = await ctx.newCDPSession(page);
          await cdp.send('DOM.enable');
          await cdp.send('CSS.enable');
          const { root } = await cdp.send('DOM.getDocument');
          const fontsOf = async (selector: string): Promise<string> => {
            const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
            if (nodeId === 0) return `${selector}: no element`;
            const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
            return `${selector}: ${fonts.map(f => `${f.familyName} (${f.postFontName}) x${f.glyphCount}`).join(' + ')}`;
          };
          const stacks = await page.evaluate(() => ({ name: getComputedStyle(document.querySelector('.fy-tc-name') as HTMLElement).fontFamily, model: getComputedStyle(document.querySelector('.fy-tc-model') as HTMLElement).fontFamily, weight: getComputedStyle(document.querySelector('.fy-tc-name') as HTMLElement).fontWeight, mono: getComputedStyle(document.documentElement).getPropertyValue('--font-mono') }));
          console.log(`FONTS ${w} ${scheme}: ${[await fontsOf('[data-pack-card="f-kai"] .fy-tc-name'), await fontsOf('[data-pack-card="f-kai"] .fy-tc-said'), await fontsOf('[data-pack-card="f-kai"] .fy-tc-model'), await fontsOf('[data-pack-card="f-kai"] .fy-tc-cost'), await fontsOf('[data-pack-card="f-kai"] .fy-tc-l4'), await fontsOf('.fy-tc-tag')].join(' · ')}`);
          console.log(`STACKS ${w} ${scheme}: name-family ${stacks.name}; name-weight ${stacks.weight}; model-family ${stacks.model}; --font-mono ${stacks.mono}`);
          const webp = await saveBoth(ctx, page, join(OUT, `${NAME}-${w}-${scheme}`), await canvas.screenshot());
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          console.log(`SHOT ${NAME}-${w}-${scheme} css ${Math.round(box?.width ?? 0)}x${Math.round(box?.height ?? 0)} png ${2 * Math.round(box?.width ?? 0)}x${2 * Math.round(box?.height ?? 0)}; webp ${webp} B; overflow-x ${overflow}; fixed/sticky inside the canvas ${fixedOrSticky}; errors ${errors.length}${errors.length > 0 ? ` :: ${errors.slice(0, 3).join(' | ')}` : ''}`);
          console.log(`PRINTED ${w} ${scheme}: ${printed.join(' · ')}`);
          for (const [id, want] of Object.entries(WANT)) expect(printed.find(p => p.startsWith(`${id}=`))).toBe(`${id}=${want}`);
          // The sizes of the website's present picture (358 x 396 and 884 x 284): said in the log, never a reason to go red.
          console.log(`SIZE ${NAME}-${w}-${scheme}: ${Math.round(box?.width ?? 0)}x${Math.round(box?.height ?? 0)} css, as before ${touch ? '358x396' : '884x284'}: ${Math.round(box?.width ?? 0) === (touch ? 358 : 884) && Math.round(box?.height ?? 0) === (touch ? 396 : 284) ? 'SAME' : 'DIFFERENT'}`);
          expect(errors).toEqual([]);
        } catch (error) {
          console.log(`FAIL ${NAME}-${w}-${scheme}: ${String(error).slice(0, 600)} | errors=${errors.slice(0, 3).join(' | ').slice(0, 600)}`);
          await page.screenshot({ path: join(OUT, `FAIL-${NAME}-${w}-${scheme}.png`), fullPage: true }).catch(() => undefined);
          throw error;
        } finally { await ctx.close(); }
      }, 120_000);
});
