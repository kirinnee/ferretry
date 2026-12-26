/** THROWAWAY (never merged): pictures of the REAL chat (ferret to ferret messages, and one sub-ferret's own chat) for the website, made-up data. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const SCENE_CSS = `html,body,#root{height:100%;margin:0}.scene-chat{box-sizing:border-box;display:flex;flex-direction:column;inset:0;position:fixed}.scene-chat .fy-transcript-shell{flex:1 1 auto;margin:0 auto;max-width:760px;padding:0 16px;width:100%;box-sizing:border-box;min-height:0}.scene-sub{position:fixed;inset:0;background:var(--bg)}`;
let browser: Browser; let directory = ''; let server: ReturnType<typeof Bun.serve> | undefined;
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-chat-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/zz-site-chat-scene.tsx'], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`build failed ${code}\n${stderr}\n${stdout}`);
  const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(m.css, 'utf8'); const js = await readFile(m.js, 'utf8');
  await mkdir(OUT, { recursive: true });
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${SCENE_CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => { const p = new URL(r.url).pathname; if (p === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } }); if (p === '/favicon.ico') return new Response(null, { status: 204 }); if (p === '/') return new Response(page, { headers: { 'content-type': 'text/html' } }); return new Response('no', { status: 404 }); } });
}, 240_000);
afterAll(async () => { server?.stop(true); if (directory) await rm(directory, { force: true, recursive: true }); });


/** Writes the PNG and its WebP twin (quality 0.92), converted in a page's canvas. */
const saveBoth = async (ctx: import('playwright-core').BrowserContext, base: string, png: Buffer): Promise<void> => {
  await Bun.write(`${base}.png`, png);
  const conv = await ctx.newPage();
  try {
    const b64 = await conv.evaluate(async (data: string) => { const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode(); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d')!.drawImage(img, 0, 0); return c.toDataURL('image/webp', 0.92).split(',')[1]; }, png.toString('base64'));
    await Bun.write(`${base}.webp`, Buffer.from(b64 as string, 'base64'));
  } finally { await conv.close(); }
};

describe('site: the real chat', () => {
  for (const scene of ['talk', 'talkshort', 'sub'] as const)
    for (const [w, h, touch] of ([[390, 844, true], [1280, 800, false]] as const).filter(c => scene !== 'talkshort' || c[0] === 390))
      for (const scheme of ['light', 'dark'] as const)
        it(`${scene} ${w} ${scheme}`, async () => {
          const ctx = await browser.newContext({ viewport: { width: w, height: 2600 }, colorScheme: scheme, deviceScaleFactor: 2, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
          try {
            const page = await ctx.newPage();
            const errors: string[] = [];
            page.on('pageerror', e => errors.push(String(e)));
            page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
            await page.goto(`${server?.url.origin}/?scene=${scene}&theme=studio-${scheme}`);
            await page.waitForSelector('[data-transcript-kind]', { timeout: 20_000 });
            await page.waitForFunction(() => document.querySelectorAll('[data-transcript-kind]').length >= 6, undefined, { timeout: 20_000 });
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(800);
            const name = scene === 'talk' ? `pack-talk-chat-${w}-${scheme}` : scene === 'talkshort' ? `pack-talk-chat-short-${w}-${scheme}` : `pack-sub-chat-${w}-${scheme}`;
            const geometry = await page.evaluate(() => {
              const rows = [...document.querySelectorAll<HTMLElement>('[data-transcript-kind]')];
              const last = rows.at(-1)?.getBoundingClientRect();
              const first = rows[0]?.getBoundingClientRect();
              const shell = document.querySelector<HTMLElement>('.fy-transcript-shell')?.getBoundingClientRect();
              const input = document.querySelector<HTMLElement>('[data-session-input]')?.getBoundingClientRect();
              return { top: first?.top ?? 0, bottom: last?.bottom ?? 0, left: shell?.left ?? 0, width: shell?.width ?? window.innerWidth, inputH: input?.height ?? 0 };
            });
            console.log(`GEOM ${name} ${JSON.stringify(geometry)}`);
            if (scene !== 'sub') {
              // Crop to the column the transcript is drawn in, from the first message to the last.
              const clip = { x: geometry.left, y: Math.max(0, geometry.top - 12), width: geometry.width, height: geometry.bottom - geometry.top + 24 };
              await saveBoth(ctx, join(OUT, name), await page.screenshot({ clip }));
              if (scene === 'talkshort') expect(clip.height).toBeLessThanOrEqual(760);
            } else {
              // The chat page is one window: fit the window to its content, then take the whole window.
              const height = Math.ceil(geometry.bottom + geometry.inputH + 24);
              await page.setViewportSize({ width: w, height });
              await page.waitForTimeout(800);
              // The window ends where the composer ends: no blank tail under it.
              const end = await page.evaluate(() => document.querySelector<HTMLElement>('.fy-chat-input__column')?.getBoundingClientRect().bottom ?? 0);
              const bottom = Math.ceil(end + 8);
              console.log(`END ${name} ${bottom}`);
              await saveBoth(ctx, join(OUT, name), await page.screenshot({ clip: { x: 0, y: 0, width: w, height: Math.min(bottom, height) } }));
            }
            console.log(`ERR ${name} ${errors.length} overflow-x ${await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)}`);
            expect(errors).toEqual([]);
          } finally { await ctx.close(); }
        }, 120_000);
});
