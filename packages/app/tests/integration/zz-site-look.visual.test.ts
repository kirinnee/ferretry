/** SCRATCH: does :target work inside an svg shown in an img, and does a changed hash restart it? */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';
setDefaultTimeout(120_000);
const appDir = resolve(import.meta.dir, '..', '..');
const out = process.env.FY_SITE_SHOTS_DIR ?? '/tmp/site-shots';
mkdirSync(out, { recursive: true });
const extra = 'svg:target [data-m="armR"]{animation:tap 0.9s ease-in-out 1 both}#b:target [data-m="armR"]{animation:tap 0.9s ease-in-out 1 both}@keyframes tap{0%{transform:none}50%{transform:rotate(60deg)}100%{transform:none}}';
const svg = readFileSync(join(appDir, 'public/landing/f-wave-teal.svg'), 'utf8').replace('</style>', `${extra}</style>`).replace('<svg ', '<svg id="a" ');
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  fetch: request => {
    const path = new URL(request.url).pathname;
    if (path === '/t.svg') return new Response(svg, { headers: { 'content-type': 'image/svg+xml' } });
    return new Response('<body style="margin:0;background:#fff"><img id="i" src="/t.svg" width="300" height="332"></body>', { headers: { 'content-type': 'text/html' } });
  },
});
describe('target in svg image', () => {
  it('works', async () => {
    const browser = await sharedChromium();
    const page = await (await browser.newContext({ viewport: { width: 320, height: 340 }, deviceScaleFactor: 1 })).newPage();
    await page.goto(server.url.origin + '/');
    await page.waitForTimeout(800);
    const shots: Buffer[] = [];
    await page.evaluate(() => { (document.getElementById('i') as HTMLImageElement).src = '/t.svg#a'; });
    for (const ms of [0, 250, 450, 700]) { await page.waitForTimeout(ms === 0 ? 120 : 200); shots.push(await page.screenshot({ type: 'png' })); await Bun.write(join(out, `target-${ms}.png`), shots[shots.length - 1]!); }
    const distinct = new Set(shots.map(s => Bun.hash(s))).size;
    console.log('TARGET distinct frames', distinct);
    expect(distinct).toBeGreaterThan(1);
  });
});
