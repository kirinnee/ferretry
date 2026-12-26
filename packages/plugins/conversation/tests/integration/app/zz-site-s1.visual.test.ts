/** THROWAWAY (website pictures): segment 1 main pictures. */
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
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-s1-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/zz-site-s1-scene.tsx'], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`build failed ${code}\n${stderr}\n${stdout}`);
  const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(m.css, 'utf8'); const js = await readFile(m.js, 'utf8');
  await mkdir(OUT, { recursive: true });
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => { const p = new URL(r.url).pathname; if (p === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } }); if (p === '/') return new Response(page, { headers: { 'content-type': 'text/html' } }); return new Response('no', { status: 404 }); } });
}, 240_000);
afterAll(async () => { server?.stop(true); if (directory) await rm(directory, { force: true, recursive: true }); });

const PIECES = ['term-claude', 'term-codex', 'chat-claude', 'chat-codex'];
describe('segment 1 pictures', () => {
  for (const [vw, w, dpr] of [[390, 390, 2]] as const)
    for (const scheme of ['light', 'dark'] as const)
      for (const piece of PIECES)
        it(`${piece} ${vw} ${scheme}`, async () => {
          const ctx = await browser.newContext({ viewport: { width: vw, height: 900 }, colorScheme: scheme, deviceScaleFactor: dpr });
          try {
            const page = await ctx.newPage();
            const errors: string[] = []; page.on('pageerror', e => errors.push(String(e)));
            await page.goto(`${server?.url.origin}/?theme=studio-${scheme}&piece=${piece}&w=${w}&h=${vw === 390 ? (piece.startsWith('chat') ? 420 : 390) : (piece.startsWith('chat') ? 540 : 450)}`);
            await page.waitForSelector('[data-piece]');
            await page.waitForTimeout(600);
            if (piece.startsWith('chat')) {
              const group = page.locator('.fy-transcript button[aria-expanded="false"]').filter({ hasText: /tools/ });
              if ((await group.count()) > 0) await group.first().click();
              await page.waitForTimeout(250);
                            await page.waitForTimeout(400);
            }
            const png = await page.locator('[data-piece]').screenshot({ path: join(OUT, `s1-${piece}-${vw}-${scheme}.png`) });
            const conv = await ctx.newPage();
            const b64 = await conv.evaluate(async (data: string) => { const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode(); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d')!.drawImage(img, 0, 0); return c.toDataURL('image/webp', 0.92).split(',')[1]; }, png.toString('base64'));
            await writeFile(join(OUT, `s1-${piece}-${vw}-${scheme}.webp`), Buffer.from(b64, 'base64'));
            if (errors.length > 0) throw new Error(errors.join('\n'));
          } finally { await ctx.close(); }
        }, 120_000);
});
