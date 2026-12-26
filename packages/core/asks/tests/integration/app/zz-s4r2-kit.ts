/** THROWAWAY (website pictures): build + serve one scene, and shoot one element (PNG + WebP). Pasted into each package's test folder. ROUND 2. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Locator } from 'playwright-core';
import { sceneBuilder } from '@ferretry/app/testing/browser';

/** Builds one scene entry (relative to `packageRoot`) and serves it from loopback. */
export async function serveScene(packageRoot: string, entry: string): Promise<{ origin: string; stop: () => Promise<void> }> {
  const directory = await mkdtemp(join(tmpdir(), 'ferretry-s4r2-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', entry], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`build failed ${entry} ${code}\n${stderr.slice(-3000)}\n${stdout.slice(-1500)}`);
  const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(m.css, 'utf8');
  const js = await readFile(m.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html,body{margin:0}body{padding:0}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: r => (new URL(r.url).pathname === '/app.js' ? new Response(js, { headers: { 'content-type': 'text/javascript' } }) : new Response(page, { headers: { 'content-type': 'text/html' } })),
  });
  return {
    origin: server.url.origin,
    stop: async () => {
      server.stop(true);
      await rm(directory, { force: true, recursive: true });
    },
  };
}

/** PNG + WebP (canvas, quality 0.92) of one PNG buffer; the WebP is written next to it. */
export async function webpOf(ctx: BrowserContext, png: Buffer, out: string, stem: string): Promise<number> {
  const conv = await ctx.newPage();
  const b64 = await conv.evaluate(async (data: string) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d')!.drawImage(img, 0, 0);
    return c.toDataURL('image/webp', 0.92).split(',')[1];
  }, png.toString('base64'));
  await conv.close();
  const webp = Buffer.from(b64, 'base64');
  await writeFile(join(out, `${stem}.webp`), webp);
  return webp.byteLength;
}

/** PNG + WebP (canvas, quality 0.92) of one element; its css size and byte counts in one line. */
export async function shoot(ctx: BrowserContext, target: Locator, out: string, stem: string): Promise<{ css: string; png: number; webp: number }> {
  const png = await target.screenshot({ path: join(out, `${stem}.png`) });
  const css = await target.evaluate(el => {
    const r = el.getBoundingClientRect();
    return `${String(Math.round(r.width))}x${String(Math.round(r.height))}`;
  });
  const webp = await webpOf(ctx, png, out, stem);
  return { css, png: png.byteLength, webp };
}

/** A phone page at the real 390 layout, light or dark, in the app's studio theme; lists what went wrong with it. `locale`: the browser's own, so the app's clock reads as it does there. */
export async function openPhone(
  browser: { newContext: (options: object) => Promise<BrowserContext> },
  origin: string,
  scheme: 'light' | 'dark',
  query: string,
  locale?: string,
) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 1100 },
    colorScheme: scheme,
    deviceScaleFactor: 2,
    ...(locale === undefined ? {} : { locale }),
  });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 200));
  });
  await page.goto(`${origin}/?theme=studio-${scheme}${query}`);
  return { ctx, page, errors };
}
