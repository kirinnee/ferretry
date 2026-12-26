/** THROWAWAY (website pictures): segment 6, a plugin's panel in the real sealed frame. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
let browser: Browser; let directory = ''; let server: ReturnType<typeof Bun.serve> | undefined;
const run = async (args: readonly string[]): Promise<string> => {
  const child = Bun.spawn([process.execPath, ...args], { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`${args.join(' ')} failed (${code}):\n${stderr}\n${stdout}`);
  return stdout;
};
beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  directory = await mkdtemp(join(tmpdir(), 'ferretry-s6-panel-'));
  const built = await run([sceneBuilder, '--out', join(directory, 'scene'), '--entry', resolve(import.meta.dir, 'fixtures/zz-site-s6-panel-scene.tsx')]);
  const manifest = JSON.parse(built.trim().split('\n').at(-1) as string) as { css: string; js: string };
  await run([resolve(import.meta.dir, '../../scripts/zz-site-s6-build.ts'), join(directory, 'parts')]);
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const frame = await readFile(join(directory, 'parts', 'plugin-frame.html'), 'utf8');
  const half = await readFile(join(directory, 'parts', 'game-half.js'), 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => {
    const path = new URL(request.url).pathname;
    if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
    if (path === '/game-half.js') return new Response(half, { headers: { 'content-type': 'text/javascript' } });
    if (path === '/plugin-frame.html') return new Response(frame, { headers: { 'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts", 'content-type': 'text/html; charset=utf-8' } });
    return new Response(page, { headers: { 'content-type': 'text/html' } });
  } });
}, 240_000);
afterAll(async () => { server?.stop(true); if (directory !== '') await rm(directory, { force: true, recursive: true }); });

describe('a plugin panel (game)', () => {
  for (const scheme of ['light', 'dark'] as const)
    for (const moves of [[], [0, 3, 4, 5]] as const)
    it(`390 ${scheme} ${moves.length}`, async () => {
      const context = await browser.newContext({ viewport: { width: 390, height: 600 }, colorScheme: scheme, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
      const origin = server?.url.origin ?? '';
      await context.route('**/*', async route => (new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort()));
      const tab = await context.newPage();
      const errors: string[] = []; tab.on('pageerror', e => errors.push(String(e))); tab.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      try {
        await tab.goto(`${origin}/?theme=studio-${scheme}`);
        await tab.waitForSelector('iframe');
        const handle = await tab.$('iframe');
        const frame = await handle?.contentFrame();
        if (frame === null || frame === undefined) throw new Error('no frame');
        await frame.waitForSelector('[data-cell="8"]', { timeout: 20_000 });
        for (const at of moves) { await frame.locator(`[data-cell="${at}"]`).click(); await tab.waitForTimeout(200); }
        await tab.waitForFunction(() => (document.querySelector('iframe')?.getBoundingClientRect().height ?? 0) > 150);
        await tab.waitForTimeout(900);
        const loc = tab.locator('[data-shot]');
        const box = await loc.boundingBox();
        const png = await loc.screenshot();
        await writeFile(join(OUT, `panel-game-${moves.length === 0 ? 'new' : 'play'}-390-${scheme}.png`), png);
        console.log(`SHOT panel-game-${moves.length}-${scheme} css ${Math.round(box?.width ?? 0)}x${Math.round(box?.height ?? 0)} png ${png.length} errors ${JSON.stringify(errors)} status ${await frame.locator('[data-status]').textContent()}`);
        expect(errors).toEqual([]);
      } finally { await context.close(); }
    }, 90_000);
});
