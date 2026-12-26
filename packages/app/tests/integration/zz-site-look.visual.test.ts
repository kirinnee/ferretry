/** SCRATCH (never committed): frames of a tap on a waving ferret and on a sitting one, at 390 and 1280. */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';
setDefaultTimeout(240_000);
const appDir = resolve(import.meta.dir, '..', '..');
const out = process.env.FY_SITE_SHOTS_DIR ?? '/tmp/site-shots';
mkdirSync(out, { recursive: true });
const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.png': 'image/png' };
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  fetch: request => {
    const path = new URL(request.url).pathname;
    if (path === '/bare') {
      const pic = new URL(request.url).searchParams.get('pic') ?? 'f-wave-teal';
      const w = new URL(request.url).searchParams.get('w') ?? '300';
      return new Response(`<body style="margin:0;background:#e9e4f5"><div class="sc" style="padding:20px"><img class="fe" src="/landing/${pic}.svg" width="${w}" style="display:block"></div><script src="/landing/alive.js"></script></body>`, { headers: { 'content-type': 'text/html' } });
    }
    if (path === '/' || path === '/index.html')
      return new Response(readFileSync(join(appDir, 'index.html'), 'utf8').replaceAll('%FY_RELEASE_VERSION%', '5.0').replaceAll('%FY_REPO_URL%', 'https://example.test/repo'), { headers: { 'content-type': 'text/html' } });
    const file = join(appDir, 'public', path);
    if (existsSync(file) && file.startsWith(join(appDir, 'public')))
      return new Response(Bun.file(file), { headers: { 'content-type': types[path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream' } });
    return new Response('no', { status: 404 });
  },
});
const TIMES = [0, 150, 300, 450, 600, 800, 1000, 1300];
describe('tap frames', () => {
  for (const width of [390, 1280]) {
    for (const [label, pic] of [['wave', 'f-wave-teal'], ['ear', 'f-sit-laptop'], ['ear2', 'f-sit-plugin-teal']] as const) {
      const selector = 'img.fe';
      it(`${label} at ${width}`, async () => {
        const browser = await sharedChromium();
        const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
        const page = await context.newPage();
        await page.goto(server.url.origin + '/bare?pic=' + pic + '&w=' + (width === 390 ? 300 : 420));
        await page.waitForTimeout(1200);
        const all = await page.$$(selector);
        let handle = null;
        for (const h of all) { const b = await h.boundingBox(); if (b && b.width > 60 && b.height > 60) { handle = h; break; } }
        expect(handle).not.toBeNull();
        await handle!.scrollIntoViewIfNeeded();
        await page.waitForTimeout(900);
        const box = (await handle!.boundingBox())!;
        const pad = 12;
        const clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: Math.min(box.width + 2 * pad, width), height: box.height + 2 * pad };
        const frames: Buffer[] = [];
        frames.push(await page.screenshot({ clip, type: 'png' }));
        await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.6);
        const t0 = Date.now();
        for (const ms of TIMES.slice(1)) {
          const wait = ms - (Date.now() - t0); if (wait > 0) await page.waitForTimeout(wait);
          frames.push(await page.screenshot({ clip, type: 'png' }));
        }
        const src = await handle!.getAttribute('src');
        console.log(`TAP ${label} ${width} src-after=${src} distinct=${new Set(frames.map(f => Bun.hash(f))).size}`);
        const sheet = await context.newPage();
        const w = Math.round(clip.width), h = Math.round(clip.height);
        await sheet.setViewportSize({ width: Math.min(w * frames.length, 2400), height: h + 10 });
        await sheet.setContent(`<body style="margin:0;background:#fff;display:flex">${frames.map(f => `<img src="data:image/png;base64,${f.toString('base64')}" style="width:${w}px;height:${h}px;border-right:1px solid #ccc">`).join('')}</body>`);
        await sheet.waitForTimeout(200);
        await Bun.write(join(out, `tap-${label}-${width}.png`), await sheet.screenshot({ type: 'png', fullPage: true }));
        await context.close();
      });
    }
  }
});
