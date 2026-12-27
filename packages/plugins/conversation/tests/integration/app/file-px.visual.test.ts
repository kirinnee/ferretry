import { afterAll, beforeAll, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
let browser: Browser; let directory = ''; let server: ReturnType<typeof Bun.serve> | undefined;
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-filemsg-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/file-scene.tsx'], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`scene did not build: ${stderr}\n${stdout}`);
  const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(m.css, 'utf8'); const js = await readFile(m.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => { const p = new URL(r.url).pathname; if (p === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } }); if (p === '/') return new Response(page, { headers: { 'content-type': 'text/html' } }); return new Response('no', { status: 404 }); } });
}, 240_000);
afterAll(async () => { server?.stop(true); if (directory) await rm(directory, { force: true, recursive: true }); });

for (const [name, width, height] of [['390', 390, 700], ['1440', 1440, 700]] as const)
  it(`draws a message through a file at ${name}`, async () => {
    const out = process.env['FY_BUBBLES_DIR'] ?? '';
    const tag = process.env['FY_BUBBLES_TAG'] ?? 'x';
    const ctx = await browser.newContext({ viewport: { width, height } });
    const tab = await ctx.newPage();
    await tab.goto(`http://127.0.0.1:${server?.port}/`);
    await tab.waitForSelector('.fy-handoff-text');
    const h = () => tab.evaluate(() => Math.round((document.querySelector('.fy-message-peer') as HTMLElement).getBoundingClientRect().height));
    const closed = await h();
    if (out) { await mkdir(out, { recursive: true }); await tab.screenshot({ path: join(out, `${tag}-file-closed-${name}.png`), fullPage: true }); }
    await tab.click('.fy-peer-text .fy-handoff-text');
    const opened = await h();
    if (out) await tab.screenshot({ path: join(out, `${tag}-file-open-${name}.png`), fullPage: true });
    const sideways = await tab.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    console.log(`FILEMSG-PX ${name} ${JSON.stringify({ closed, opened, sideways })}`);
    expect(opened).toBeGreaterThan(closed);
    await ctx.close();
  }, 120_000);
