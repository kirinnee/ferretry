/** SCRATCH (never committed): each part as ONE screen (the viewport), light and dark, laptop and phone; and the part's own height against the viewport. */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, readFileSync, existsSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';
setDefaultTimeout(240_000);
const appDir = resolve(import.meta.dir, '..', '..');
const out = process.env.FY_SITE_SHOTS_DIR ?? '/tmp/site-shots';
mkdirSync(out, { recursive: true });
const parts = (process.env.FY_PARTS ?? 'hero,logos,agents,pack').split(',');
const sel: Record<string, string> = { hero: '.hero', logos: '.logos', agents: '#agents', pack: '#pack', remote: '#remote', safe: '#safe', observe: '#observe', change: '#change', share: '#share', long: '#long', end: '.end' };
const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.png': 'image/png' };
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => {
  const path = new URL(request.url).pathname;
  if (path === '/' || path === '/index.html') return new Response(readFileSync(join(appDir, 'index.html'), 'utf8').replaceAll('%FY_RELEASE_VERSION%', '5.0').replaceAll('%FY_REPO_URL%', 'https://github.com/kirinnee/ferretry'), { headers: { 'content-type': 'text/html' } });
  const file = join(appDir, 'public', path);
  if (existsSync(file) && file.startsWith(join(appDir, 'public'))) return new Response(Bun.file(file), { headers: { 'content-type': types[path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream' } });
  return new Response('no', { status: 404 });
} });
const sizes: [number, number][] = (process.env.FY_SIZES ?? '1440x900,390x844').split(',').map(s => s.split('x').map(Number) as [number, number]);
const cells = sizes.flatMap(([width, height]) => (['light', 'dark'] as const).map(scheme => ({ width, height, scheme })));
describe('parts as one screen', () => {
  for (const { width, height, scheme } of cells)
    it(`${width}x${height} ${scheme}`, async () => {
      const browser = await sharedChromium();
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, deviceScaleFactor: 1, hasTouch: width < 800 });
      const page = await context.newPage();
      await page.goto(`${server.url.origin}/?stay`);
      await page.addStyleTag({ content: '.skip, .skip-link, .persistent-start { display: none !important; }' });
      await page.waitForTimeout(900);
      const total = await page.evaluate(() => document.documentElement.scrollHeight);
      for (let y = 0; y < total; y += 400) { await page.evaluate(top => window.scrollTo(0, top), y); await page.waitForTimeout(50); }
      if (true) {
        const dbg = await page.evaluate(q => Array.from(document.querySelectorAll(q)).map(e => { const b = e.getBoundingClientRect(); const cs = getComputedStyle(e); return e.tagName + '.' + e.className + ' ' + Math.round(b.left) + ',' + Math.round(b.top + scrollY) + ' ' + Math.round(b.width) + 'x' + Math.round(b.height) + ' disp=' + cs.display + ' mt=' + cs.marginTop + ' mb=' + cs.marginBottom + ' pos=' + cs.position + ' alignSelf=' + cs.alignSelf; }), "#agents, #agents .part-in, #agents .part-copy, #agents .part-scene, #agents .scene, #agents .scene > *, #agents .pair, #agents .pair > *");
        appendFileSync(join(out, 'measure.txt'), 'DEBUG ' + width + ' ' + scheme + '\n' + dbg.join('\n') + '\n');
      }
      for (const name of parts) {
        const s = sel[name] ?? name;
        const r = await page.evaluate(q => { const e = document.querySelector(q); if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top + scrollY, h: b.height }; }, s);
        if (r === null) { appendFileSync(join(out, 'measure.txt'), `${name} ${width}x${height} ${scheme}: MISSING\n`); continue; }
        await page.evaluate(top => window.scrollTo(0, top), Math.max(0, r.top - 0));
        await page.waitForTimeout(500);
        appendFileSync(join(out, 'measure.txt'), `${name} ${width}x${height} ${scheme}: section ${Math.round(r.h)}px of ${height}px (${r.h <= height ? 'FITS' : 'TOO TALL by ' + Math.round(r.h - height)})\n`);
        await page.mouse.move(2, 2);
        await page.screenshot({ path: join(out, `one-${name}-${width}x${height}-${scheme}.jpg`), type: 'jpeg', quality: 70, animations: 'disabled' });
        if (process.env.FY_SCENES) {
          const tabs = await page.locator(`${s} .names [role=tab]`).count();
          for (let i = 1; i < tabs; i++) {
            if (!(await page.locator(`${s} .names [role=tab]`).nth(i).isVisible())) continue;
            await page.locator(`${s} .names [role=tab]`).nth(i).click();
            await page.waitForTimeout(300);
            const r2 = await page.evaluate(q => { const e = document.querySelector(q); const b = e!.getBoundingClientRect(); return { top: b.top + scrollY, h: b.height }; }, s);
            await page.evaluate(top => window.scrollTo(0, top), r2.top);
            appendFileSync(join(out, 'measure.txt'), `${name} scene ${i + 1} ${width}x${height} ${scheme}: section ${Math.round(r2.h)}px (${r2.h <= height ? 'FITS' : 'TOO TALL by ' + Math.round(r2.h - height)})\n`);
            await page.mouse.move(2, 2);
            await page.screenshot({ path: join(out, `one-${name}-s${i + 1}-${width}x${height}-${scheme}.jpg`), type: 'jpeg', quality: 70, animations: 'disabled' });
          }
          await page.locator(`${s} .names [role=tab]`).first().click();
        }
      }
      await context.close();
    });
});
