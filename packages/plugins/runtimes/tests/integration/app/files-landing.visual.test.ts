import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);
let directory = '';
let server: ReturnType<typeof Bun.serve>;
let browser: Awaited<ReturnType<typeof sharedChromium>>;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'login-card-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/files-landing-scene.tsx'],
    { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exit !== 0) throw new Error(`scene build failed: ${stderr}\n${stdout}`);
  const built = JSON.parse(stdout.trim().split('\n').at(-1)!) as { css: string; js: string };
  const [css, js] = await Promise.all([readFile(built.css, 'utf8'), readFile(built.js, 'utf8')]);
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const url = new URL(request.url);
      if (url.pathname === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (url.pathname === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const SHOTS = [
  ['390-fresh-mistake', 'fresh'],
  ['390-side-waiting-change', 'side'],
  ['390-side-held-removal', 'removal'],
] as const;
for (const [name, variant] of SHOTS) {
  it(`takes Settings › Files right after Open: ${name}`, async () => {
    const out = process.env.FY_NOTICE_SHOTS_DIR ?? '/tmp';
    await mkdir(out, { recursive: true });
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      colorScheme: 'light',
      reducedMotion: 'reduce',
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    try {
      const page = await context.newPage();
      await page.goto(`${server.url.origin}/?theme=studio-light&variant=${variant}`);
      await page.waitForSelector(variant === 'fresh' ? '[data-config-editor]' : '[data-config-confirm]');
      await page.waitForTimeout(700);
      await page.screenshot({ path: join(out, `files-landing-${name}.jpg`), type: 'jpeg', quality: 80 });
    } finally {
      await context.close();
    }
  });
}
