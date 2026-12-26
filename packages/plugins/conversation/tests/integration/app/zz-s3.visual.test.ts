/** THROWAWAY (never merged): real-Chrome pictures of the remote-first pieces (real components, made-up data), for the website. */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const CSS = `html,body{margin:0}body{padding:0}`;
let browser: Browser; let directory = ''; let server: ReturnType<typeof Bun.serve> | undefined;
let bundle: { css: string; js: string } | undefined; let buildError = '';

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-s3-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/zz-s3-scene.tsx'], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) { buildError = `build failed ${code}\n${stderr.slice(-4000)}\n${stdout.slice(-2000)}`; console.log(`BUILD FAILED: ${buildError}`); return; }
  const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  bundle = { css: await readFile(m.css, 'utf8'), js: await readFile(m.js, 'utf8') };
  await mkdir(OUT, { recursive: true });
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${bundle.css}</style><style>${CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => { const p = new URL(r.url).pathname;
      const font = /\/(jetbrains-mono-latin-(?:400|700)-normal)(?:-[a-z0-9]+)?\.woff2$/u.exec(p);
      if (font !== null) return new Response(Bun.file(join(packageRoot, `../../../../../app/src/theme/packs/font/jetbrains-mono/${font[1]}.woff2`)), { headers: { 'content-type': 'font/woff2' } });
      if (p === '/app.js') return new Response(bundle?.js ?? '', { headers: { 'content-type': 'text/javascript' } }); if (p === '/') return new Response(page, { headers: { 'content-type': 'text/html' } }); return new Response('no', { status: 404 }); } });
}, 240_000);
afterAll(async () => { server?.stop(true); if (directory) await rm(directory, { force: true, recursive: true }); });

/** file stem → box height in css px (0 = the piece's own height). */
const PIECES: Record<string, number> = { main: 780, terminal: 470, browser: 540, 'browser-still': 560, 'connection-relay': 0, 'connection-direct': 0, 'connection-choice': 0, paired: 0, machines: 0 };
const HEIGHTS: Record<string, number> = {};

describe('segment 3 pictures (remote-first)', () => {
  for (const scheme of ['light', 'dark'] as const)
    for (const [piece, box] of Object.entries(PIECES))
      it(`${piece} ${scheme}`, async () => {
        if (buildError !== '') throw new Error(buildError);
        const ctx = await browser.newContext({ viewport: { width: 390, height: 1000 }, colorScheme: scheme, deviceScaleFactor: 2 });
        try {
          const page = await ctx.newPage();
          const errors: string[] = []; const noise: string[] = [];
          page.on('pageerror', e => errors.push(String(e)));
          page.on('response', r => { if (r.status() >= 400) noise.push(`${String(r.status())} ${r.url().slice(-90)}`); });
          page.on('console', m => { if (m.type() === 'error') noise.push(`console: ${m.text().slice(0, 160)}`); });
          await page.goto(`${server?.url.origin}/?theme=studio-${scheme}&piece=${piece}${box > 0 ? `&h=${box}` : ''}`);
          await page.waitForSelector('[data-piece]', { timeout: 30_000 });
          if (piece === 'main' || piece === 'terminal') {
            await page.waitForSelector('[role="toolbar"][aria-label="Terminal keys"]', { timeout: 30_000 });
            await page.waitForFunction(() => (document.querySelector('.xterm-rows')?.textContent ?? '').includes('42 pass'), undefined, { timeout: 30_000 });
            await page.waitForTimeout(900);
          } else if (piece === 'browser') {
            try {
              await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('[data-piece] img')].some(img => img.complete && img.naturalWidth > 0), undefined, { timeout: 20_000 });
            } catch (error) {
              const diag = await page.evaluate(() => ({ text: (document.querySelector('[data-piece]')?.textContent ?? '').slice(0, 500), viewer: document.querySelectorAll('.fy-remote-browser').length, cover: document.querySelector('[data-browser-unavailable]')?.getAttribute('data-browser-unavailable') ?? null, html: (document.querySelector('[data-piece]')?.innerHTML ?? '').slice(0, 700) }));
              console.log(`BROWSER DIAG ${JSON.stringify(diag)}`);
              throw error;
            }
            await page.waitForTimeout(900);
          } else if (piece === 'connection-relay' || piece === 'connection-direct') {
            await page.locator('[data-connection-details-toggle]').click();
            await page.waitForSelector('[data-connection-stats]', { timeout: 15_000 });
            await page.waitForTimeout(800);
            // The opened card goes on below (the carrier choice, what each party can see, the runbook link). Whole when it fits
            // in 800 css px; else the picture ends after the live numbers and the cut edge is closed with the card's own edge.
            const whole = await page.evaluate(() => Math.round((document.querySelector('[data-active-carrier]') as HTMLElement).getBoundingClientRect().height));
            if (whole > 800) {
              await page.evaluate(() => {
                const box = document.querySelector('[data-piece]') as HTMLElement;
                const card = document.querySelector('[data-active-carrier]') as HTMLElement;
                const end = (document.querySelector('[data-connection-stats]') as HTMLElement).getBoundingClientRect().bottom;
                const style = getComputedStyle(card);
                box.style.height = `${String(Math.ceil(end - box.getBoundingClientRect().top + Number.parseFloat(style.paddingBottom)))}px`;
                box.style.borderBottom = `${style.borderBottomWidth} ${style.borderBottomStyle} ${style.borderBottomColor}`;
                box.style.borderBottomLeftRadius = style.borderBottomLeftRadius;
                box.style.borderBottomRightRadius = style.borderBottomRightRadius;
              });
              await page.waitForTimeout(200);
            }
            console.log(`CARD ${piece} whole ${String(whole)}`);
          } else await page.waitForTimeout(700);
          const scrolled = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
          const png = await page.locator('[data-piece]').screenshot({ path: join(OUT, `s3-${piece}-390-${scheme}.png`) });
          const size = await page.locator('[data-piece]').evaluate(el => { const r = el.getBoundingClientRect(); return `${String(Math.round(r.width))}x${String(Math.round(r.height))}`; });
          HEIGHTS[`${piece} ${scheme}`] = Number(size.split('x')[1]);
          const conv = await ctx.newPage();
          const b64 = await conv.evaluate(async (data: string) => { const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode(); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d')!.drawImage(img, 0, 0); return c.toDataURL('image/webp', 0.92).split(',')[1]; }, png.toString('base64'));
          await writeFile(join(OUT, `s3-${piece}-390-${scheme}.webp`), Buffer.from(b64, 'base64'));
          console.log(`SHOT s3-${piece}-390-${scheme} css ${size} png ${String(png.byteLength)} bytes sideways ${String(scrolled)} pageErrors ${String(errors.length)} noise ${[...new Set(noise)].slice(0, 4).join(' | ').slice(0, 420)}`);
          if (errors.length > 0) throw new Error(errors.slice(0, 6).join('\n'));
          if (scrolled) throw new Error('the page scrolls sideways');
        } finally { await ctx.close(); }
      }, 150_000);
});
