import { afterAll, beforeAll, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
setDefaultTimeout(120_000);
let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;
const OUT = process.env.SHOTS_OUT as string;
beforeAll(async () => {
  await mkdir(OUT, { recursive: true });
  const directory = await mkdtemp(join(tmpdir(), 'su-shots-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/setup-flow-scene.tsx'], { cwd: import.meta.dir, stderr: 'inherit', stdout: 'pipe' });
  const stdout = await new Response(child.stdout).text();
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => new URL(r.url).pathname === '/app.js' ? new Response(js, { headers: { 'content-type': 'text/javascript' } }) : new Response(page, { headers: { 'content-type': 'text/html' } }) });
  browser = await sharedChromium();
}, 240_000);
afterAll(() => void server?.stop(true));
it('shots', async () => {
  for (const [w, h] of [[390, 844], [1280, 800]] as const)
    for (const scheme of ['light', 'dark'] as const) {
      const context = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, isMobile: w === 390, hasTouch: w === 390 });
      const tab = await context.newPage();
      for (const scene of ['opening', 'end-away', 'end-unsaved', 'end']) {
        await tab.goto(`${server?.url.origin}/?theme=studio-${scheme}&case=${scene}`);
        await tab.waitForSelector('[data-scene-ready]');
        await tab.waitForTimeout(1500);
        await tab.screenshot({ path: `${OUT}/${scene}-${w}-${scheme}.jpg`, type: 'jpeg', quality: 70 });
      }
      await context.close();
    }
});
