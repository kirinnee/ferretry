/**
 * THROWAWAY (never merged): contact sheets of the landing page. For every part, size (390 x 844, 1280 x 720) and colour scheme:
 * every tab clicked, the screen shot as the visitor sees it (the part at the top of the window), the four side by side in ONE jpeg,
 * plus a line per tab with the part's height against the window. Output: <FY_TRIAL_DIR>/sheet-<size>-<scheme>-<part>.jpg and sheet.txt.
 */
import { describe, test, setDefaultTimeout } from 'bun:test';
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(900_000);
const appDir = resolve(import.meta.dir, '../..');
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/sheet';
mkdirSync(OUT, { recursive: true });
const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.png': 'image/png' };
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: request => {
    const path = new URL(request.url).pathname;
    if (path === '/' || path === '/index.html')
      return new Response(readFileSync(join(appDir, 'index.html'), 'utf8').replaceAll('%FY_RELEASE_VERSION%', '5.0').replaceAll('%FY_REPO_URL%', 'https://example.test/repo'), { headers: { 'content-type': 'text/html' } });
    const file = join(appDir, 'public', path);
    if (existsSync(file) && file.startsWith(join(appDir, 'public')))
      return new Response(Bun.file(file), { headers: { 'content-type': types[path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream' } });
    return new Response('no', { status: 404 });
  },
});
const PARTS = ['agents', 'pack', 'remote', 'safe', 'observe', 'change', 'share', 'long'] as const;
const SIZES = [{ n: '390', w: 390, h: 844 }, { n: '1280', w: 1280, h: 720 }] as const;
const only = (process.env.FY_SITE_ONLY ?? '').split(',').filter(Boolean);

describe('landing sheets', () => {
  for (const size of SIZES) for (const scheme of ['light', 'dark'] as const) {
    if (only.length > 0 && !only.includes(size.n) && !only.includes(scheme)) continue;
    test(`${size.n} ${scheme}`, async () => {
      const browser = await sharedChromium();
      const context = await browser.newContext({ viewport: { width: size.w, height: size.h }, colorScheme: scheme, reducedMotion: 'reduce', deviceScaleFactor: 1 });
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${server.port}/`);
      await page.waitForTimeout(800);
      for (const part of PARTS) {
        const shots: string[] = [];
        const tabs = await page.locator(`#${part} [role="tab"]:visible`).count();
        for (let i = 0; i < tabs; i += 1) {
          await page.locator(`#${part} [role="tab"]:visible`).nth(i).click();
          await page.evaluate(id => {
            const el = document.getElementById(id);
            if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 0);
          }, part);
          await page.waitForTimeout(500);
          await page.evaluate(() => Promise.race([Promise.all([...document.images].filter(i => i.getBoundingClientRect().width > 0 && !i.complete).map(i => i.decode().catch(() => undefined))), new Promise(done => setTimeout(done, 3000))]));
          const m = await page.evaluate(id => {
            const sec = document.getElementById(id)!;
            const win = sec.querySelector('.scene[data-on] .winw, .scene[data-on] .stack')?.getBoundingClientRect();
            const r = sec.getBoundingClientRect();
            return { h: Math.round(r.height), top: Math.round(win?.top ?? -1), wh: Math.round(win?.height ?? -1), over: document.documentElement.scrollWidth - window.innerWidth };
          }, part);
          appendFileSync(join(OUT, 'sheet.txt'), `${size.n} ${scheme} ${part} tab ${i + 1}/${tabs}: section ${m.h}px of ${size.h}; window top ${m.top}, height ${m.wh}; sideways overflow ${m.over}\n`);
          shots.push((await page.screenshot({ type: 'jpeg', quality: 72 })).toString('base64'));
        }
        const conv = await context.newPage();
        const jpeg: string = await conv.evaluate(async (input: { shots: string[]; w: number; h: number; scale: number }) => {
          const c = document.createElement('canvas');
          const sw = Math.round(input.w * input.scale), sh = Math.round(input.h * input.scale);
          c.width = sw * input.shots.length + 6 * (input.shots.length - 1);
          c.height = sh;
          const ctx = c.getContext('2d')!;
          ctx.fillStyle = '#888'; ctx.fillRect(0, 0, c.width, c.height);
          for (let k = 0; k < input.shots.length; k += 1) {
            const img = new Image();
            img.src = `data:image/jpeg;base64,${input.shots[k]}`;
            await img.decode();
            ctx.drawImage(img, k * (sw + 6), 0, sw, sh);
          }
          return c.toDataURL('image/jpeg', 0.8).split(',')[1] ?? '';
        }, { shots, w: size.w, h: size.h, scale: size.w === 390 ? 0.8 : 0.5 });
        await conv.close();
        writeFileSync(join(OUT, `sheet-${size.n}-${scheme}-${part}.jpg`), Buffer.from(jpeg, 'base64'));
      }
      await context.close();
    });
  }
});
