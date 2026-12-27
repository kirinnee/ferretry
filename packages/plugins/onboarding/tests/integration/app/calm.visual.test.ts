import { afterAll, beforeAll, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(240_000);
const packageRoot = import.meta.dir;
let browser: Browser;
const dirs: string[] = [];
const servers: Record<string, ReturnType<typeof Bun.serve>> = {};

const build = async (entry: string) => {
  const directory = await mkdtemp(join(tmpdir(), 'ferretry-calm-'));
  dirs.push(directory);
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', entry], {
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
  servers[entry] = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
};
beforeAll(async () => {
  await build('fixtures/calm-a-scene.tsx');
  await build('fixtures/calm-b-scene.tsx');
  browser = await sharedChromium();
}, 240_000);
afterAll(async () => {
  for (const server of Object.values(servers)) server.stop(true);
  for (const directory of dirs) await rm(directory, { force: true, recursive: true });
});

it('shoots the setup page with one account and the last page at 390', async () => {
  const out = process.env.FY_SHOTS_DIR ?? '/tmp/calm-shots';
  await mkdir(out, { recursive: true });
  for (const [entry, name] of [
    ['fixtures/calm-a-scene.tsx', 'setup-one-account'],
    ['fixtures/calm-b-scene.tsx', 'last-page'],
  ] as const)
    for (const theme of ['studio-light', 'studio-dark'] as const) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
      const tab = await context.newPage();
      const errors: string[] = [];
      tab.on('pageerror', error => errors.push(error.message));
      await tab.goto(`http://127.0.0.1:${servers[entry]?.port}/?theme=${theme}`);
      await tab.waitForTimeout(entry.includes('-b-') ? 4000 : 1500);
      await tab.screenshot({ path: join(out, `390-${theme.replace('studio-', '')}-${name}.png`) });
      if (errors.length > 0) console.log(`ERRORS ${name}: ${errors.join(' | ')}`);
      await context.close();
    }
});
