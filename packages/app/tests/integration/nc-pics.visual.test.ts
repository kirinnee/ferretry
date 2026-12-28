import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);
const out = process.env.NC_SHOTS ?? '/tmp/nc-shots';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'nc-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/nc-scene.tsx'], {
    cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`scene: ${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => new URL(r.url).pathname === '/app.js' ? new Response(js, { headers: { 'content-type': 'text/javascript' } }) : new Response(page, { headers: { 'content-type': 'text/html' } }) });
  browser = await sharedChromium();
  await mkdir(out, { recursive: true });
}, 180_000);
afterAll(async () => { server?.stop(true); if (directory !== '') await rm(directory, { force: true, recursive: true }); });
for (const [w, h, phone] of [[390, 844, true], [1280, 900, false]] as const)
  for (const scheme of ['light', 'dark'] as const)
    for (const n of [1, 5])
      it(`${w} ${scheme} ${n}`, async () => {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, deviceScaleFactor: phone ? 2 : 1, hasTouch: phone, isMobile: phone });
        const tab = await ctx.newPage();
        await tab.goto(`${server?.url.origin}/d/ws?theme=studio-${scheme}&n=${n}`);
        await tab.waitForSelector('[data-not-counted]');
        await tab.evaluate(() => new Promise<void>(d => requestAnimationFrame(() => requestAnimationFrame(() => d()))));
        const box = await tab.locator('[data-not-counted]').boundingBox();
        expect(box && box.x >= 0 && box.x + box.width <= w, 'inside').toBe(true);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        await tab.screenshot({ path: join(out, `notcounted-${w}-${scheme}-${n}.png`) });
        console.log(`SHOT notcounted-${w}-${scheme}-${n}.png lines=${await tab.locator('[data-not-counted-line]').count()}`);
        await ctx.close();
      });
