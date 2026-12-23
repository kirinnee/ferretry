import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { readFileSync as readSync } from 'node:fs';
import { mkdirSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const packageRoot = import.meta.dir;
const OUT = process.env.VW_SHOTS_DIR ?? '/home/kirin/runs/vwhich-shots-out';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  mkdirSync(OUT, { recursive: true });
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'vwhich-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/vwhich-scene.tsx'], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => {
    const path = new URL(request.url).pathname;
    if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
    return new Response(page, { headers: { 'content-type': 'text/html' } });
  } });
}, 240_000);
afterAll(async () => { server?.stop(true); if (directory !== '') await rm(directory, { force: true, recursive: true }); });

const STATES = ['fast', 'notyet', 'gaveup', 'stranded', 'native-picked'] as const;
const THEMES = [['light', 'studio-light'], ['dark', 'studio-dark'], ['paint', 'studio-light']] as const;
const VIEWS = [{ name: '390', width: 390, height: 844, phone: true }, { name: '1280', width: 1280, height: 900, phone: false }] as const;

describe('voice which pictures', () => {
  for (const view of VIEWS)
    for (const [themeName, theme] of THEMES)
      it(`${view.name} ${themeName}`, async () => {
        for (const state of STATES) {
          const context = await browser.newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: view.phone ? 2 : 1, hasTouch: view.phone, isMobile: view.phone, colorScheme: themeName === 'dark' ? 'dark' : 'light' });
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route => (new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort()));
          const page = await context.newPage();
          await page.goto(`${origin}/d/ws/settings/voice/voice-mode?theme=${theme}&state=${state}`);
          await page.waitForSelector('[data-setting-row="Speech on this machine"]', { timeout: 15_000 });
          if (themeName === 'paint') await page.evaluate(() => { const root = document.documentElement.dataset; root.style = 'paint'; root.mode = 'light'; });
          await page.waitForTimeout(600);
          const body = await page.locator('body').innerText();
          await Bun.write(`${OUT}/${view.name}-${themeName}-${state}.txt`, body);
          await page.screenshot({ path: `${OUT}/${view.name}-${themeName}-${state}.jpg`, type: 'jpeg', quality: 80, fullPage: true });
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
          await Bun.write(`${OUT}/${view.name}-${themeName}-${state}.overflow`, String(overflow));
          await context.close();
        }
      });
  it('one sheet', async () => {
    const shown = ['fast', 'notyet', 'gaveup', 'stranded'] as const;
    const themes = ['light', 'dark', 'paint'] as const;
    const img = (name: string, width: number): string =>
      `<figure><img width="${width}" src="data:image/jpeg;base64,${readSync(`${OUT}/${name}.jpg`).toString('base64')}"><figcaption>${name}</figcaption></figure>`;
    const rows = (view: string, width: number): string =>
      themes.map(theme => `<div class="row">${shown.map(state => img(`${view}-${theme}-${state}`, width)).join('')}</div>`).join('');
    const html = `<!doctype html><meta charset="utf-8"><style>body{margin:12px;font:12px sans-serif;background:#888}.row{display:flex;gap:8px;margin-bottom:8px;align-items:flex-start}figure{margin:0}img{display:block}h2{margin:8px 0}</style><h2>390 wide: Fast voice | Slow, not installed yet | Slow, would not start | Needs attention (rows: light, dark, Paint)</h2>${rows('390', 230)}<h2>1280 wide (same order)</h2>${rows('1280', 470)}`;
    const context = await browser.newContext({ viewport: { width: 1980, height: 900 } });
    const page = await context.newPage();
    await page.setContent(html);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${OUT}/sheet.jpg`, type: 'jpeg', quality: 70, fullPage: true });
    await context.close();
  });
});
