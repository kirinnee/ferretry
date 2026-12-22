/**
 * The CONNECT page, then the CONFIRM page, on a phone (390, light), in a real browser over the pairing scene
 * (`fixtures/pairing-scene.tsx`: the REAL `PairingScreen`, fake data, the fixed fake pairing code only).
 * Connect draws (Scan is the page's act on a phone), Confirm asks for no machine name, and neither throws or scrolls sideways.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-connect-confirm-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/pairing-scene.tsx'],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html,body{height:100%;margin:0}</style></head><body class="bg-bg text-fg"><div id="root" data-scroller="" style="height:100vh;overflow:auto"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

it('connect, then confirm: both draw, Confirm asks for no name, nothing throws or scrolls sideways', async () => {
  const context = await (await sharedChromium()).newContext({
    viewport: { width: 390, height: 800 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(String(error)));
  tab.on('console', message => {
    if (message.type() === 'error') problems.push(message.text());
  });
  const sideways = () =>
    tab.evaluate(() =>
      Math.max(
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
        document.body.scrollWidth - document.body.clientWidth,
      ),
    );
  try {
    const look = 'style=studio&palette=studio&mode=light&motion=reduced';
    // Connect: a phone that can scan opens its camera by itself; the page is the browse stage.
    await tab.goto(`${origin}/?arrival=cold&device=mobile&scan=camera&${look}`);
    await tab.waitForSelector('[data-pairing-stage="browse"]');
    expect(await sideways(), 'sideways overflow on Connect').toBeLessThanOrEqual(0);
    // Confirm: the pairing link's page. The host's name is used, so there is no field to fill.
    await tab.goto(`${origin}/?arrival=link&device=mobile&scan=camera&${look}`);
    await tab.waitForSelector('[data-pairing-stage="confirm"]');
    expect(await tab.locator('[data-pairing-stage] input:not([type="hidden"])').count(), 'Confirm has no field').toBe(
      0,
    );
    expect(await sideways(), 'sideways overflow on Confirm').toBeLessThanOrEqual(0);
    expect(problems).toEqual([]);
  } finally {
    await context.close();
  }
});
