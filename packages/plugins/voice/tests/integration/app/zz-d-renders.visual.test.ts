import { afterAll, beforeAll, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(240_000);
let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;
beforeAll(async () => {
  browser = await sharedChromium();
  const directory = await mkdtemp(join(tmpdir(), 'ferretry-d-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/zz-d-scene.tsx'], {
    cwd: import.meta.dir,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`scene build failed:\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => (new URL(r.url).pathname === '/app.js' ? new Response(js, { headers: { 'content-type': 'text/javascript' } }) : new Response(page, { headers: { 'content-type': 'text/html' } })) });
}, 240_000);
afterAll(() => server?.stop(true));

const OUT = process.env.D_OUT ?? '/tmp/d-out';
it('draws the three d-* subjects', async () => {
  await mkdir(OUT, { recursive: true });
  const report: string[] = [];
  for (const [vw, vh, phone] of [[390, 844, true], [1280, 900, false]] as const) {
    for (const mode of ['light', 'dark'] as const) {
      for (const scene of ['ask', 'held', 'copy'] as const) {
        const context = await browser.newContext({
          viewport: { width: vw, height: vh },
          deviceScaleFactor: phone ? 2 : 1,
          hasTouch: phone,
          isMobile: phone,
          colorScheme: mode,
        });
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        await page.goto(`${server?.url.origin}/?scene=${scene}&theme=studio-${mode}`);
        if (scene === 'ask') await page.getByRole('radio', { name: 'ElevenLabs' }).click();
        await page.waitForTimeout(400);
        const file = `${OUT}/d-${vw}-${mode}-${scene}.png`;
        await page.screenshot({ path: file, fullPage: true });
        const small = await page.evaluate(() => {
          const bad: string[] = [];
          for (const el of document.querySelectorAll('button, [role=radio], input')) {
            const r = (el as HTMLElement).getBoundingClientRect();
            if (r.width > 0 && r.height > 0 && r.height < 44) bad.push(`${(el as HTMLElement).textContent?.trim().slice(0, 24) ?? el.tagName}:${Math.round(r.height)}`);
          }
          return { bad, overflowX: document.documentElement.scrollWidth > window.innerWidth };
        });
        report.push(`${vw} ${mode} ${scene}: overflowX=${small.overflowX} under44=[${small.bad.join(', ')}]`);
        await context.close();
      }
    }
  }
  console.log('REPORT\n' + report.join('\n'));
}, 240_000);
