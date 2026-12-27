import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(240_000);
const packageRoot = import.meta.dir;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-repo-pick-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/repo-pick-scene.tsx'], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      if (new URL(request.url).pathname === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
}, 180_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

describe('repository picker pictures and the 1,000-row measure', () => {
  it('shoots the special rows at 390 and 1280 dark, and measures 1,000 rows at 390 with the CPU slowed 4x', async () => {
    const out = process.env.FY_SHOTS_DIR ?? '/tmp/repo-shots';
    await mkdir(out, { recursive: true });
    const origin = `http://127.0.0.1:${server?.port}`;
    for (const [width, height] of [[390, 844], [1280, 720]] as const) {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
      const tab = await context.newPage();
      await tab.goto(`${origin}/?theme=studio-dark&rows=special`);
      await tab.waitForSelector('[data-choice]', { timeout: 15_000 });
      await tab.locator('[data-choice="2"]').click();
      await tab.locator('[data-choice="3"]').click();
      await tab.locator('[data-choice="4"]').click();
      await tab.locator('[data-choice="9"]').scrollIntoViewIfNeeded();
      await tab.waitForTimeout(400);
      await tab.screenshot({ path: join(out, `${width}-dark-special.png`) });
      await context.close();
    }
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
    const tab = await context.newPage();
    const cdp = await context.newCDPSession(tab);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const t0 = Date.now();
    await tab.goto(`${origin}/?theme=studio-dark&rows=thousand`);
    await tab.waitForSelector('[data-choice]', { timeout: 60_000 });
    const opening = Date.now() - t0;
    const probe = (action: string) =>
      tab.evaluate(async (what: string) => {
        const start = performance.now();
        if (what === 'tick') (document.querySelector('[data-choice="5"] input') as HTMLInputElement).click();
        else {
          const input = document.querySelector('[data-repo-search]') as HTMLInputElement;
          const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          set?.call(input, 's');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return Math.round(performance.now() - start);
      }, action);
    const tick = await probe('tick');
    const tick2 = await probe('tick');
    const letter = await probe('letter');
    const rowsInDom = await tab.locator('[data-choice]').count();
    await writeFile(join(out, 'measure.txt'), `thousand rows, 390 wide, CPU 4x slowed\nopening (goto to first row): ${opening} ms\none tick: ${tick} ms, again: ${tick2} ms\none letter in the search: ${letter} ms\nrows in the DOM: ${rowsInDom}\n`);
    await context.close();
  });
});
