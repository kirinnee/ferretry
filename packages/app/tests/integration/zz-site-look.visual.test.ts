/** SCRATCH (never committed): looks at the landing page and the get-started page in real Chrome, at four widths, light and dark. */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(240_000);
const appDir = resolve(import.meta.dir, '..', '..');
const out = process.env.FY_SITE_SHOTS_DIR ?? '/tmp/site-shots';
mkdirSync(out, { recursive: true });
const getStarted = resolve(appDir, '..', 'plugins', 'onboarding', 'app', 'get-started', 'index.html');

const types: Record<string, string> = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.png': 'image/png',
};
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: request => {
    const path = new URL(request.url).pathname;
    const stamp = (text: string) => text.replaceAll('%FY_RELEASE_VERSION%', '5.0').replaceAll('%FY_REPO_URL%', 'https://example.test/repo');
    if (path === '/' || path === '/index.html')
      return new Response(stamp(readFileSync(join(appDir, 'index.html'), 'utf8')), { headers: { 'content-type': 'text/html' } });
    if (path === '/get-started/' || path === '/get-started')
      return new Response(stamp(readFileSync(getStarted, 'utf8')), { headers: { 'content-type': 'text/html' } });
    const file = join(appDir, 'public', path);
    if (existsSync(file) && file.startsWith(join(appDir, 'public')))
      return new Response(Bun.file(file), { headers: { 'content-type': types[path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream' } });
    return new Response('no', { status: 404 });
  },
});
const origin = server.url.origin;

describe('wide at 195', () => {
  it('lists', async () => {
    const browser = await sharedChromium();
    const context = await browser.newContext({ viewport: { width: 195, height: 450 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(`${origin}/?stay`);
    await page.waitForTimeout(600);
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('body *')).filter(el => { const r = el.getBoundingClientRect(); return r.right > 196 && r.width > 0 && !el.closest('.hill,.herd,svg'); }).slice(0, 25).map(el => `${el.tagName.toLowerCase()}.${(el as HTMLElement).className} ${Math.round(el.getBoundingClientRect().left)}..${Math.round(el.getBoundingClientRect().right)} ${(el.textContent ?? '').trim().slice(0, 24)}`));
    console.log('WIDE\n' + rows.join('\n'));
    expect(true).toBe(true);
  });
});
