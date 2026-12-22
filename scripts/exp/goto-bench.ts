/** EXPERIMENT ONLY: what one page load of a scene costs, and what makes it cheaper. Run inside packages/app (playwright-core resolves there). */
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { sceneBuilder } from './scene-builder-path.ts';

const dir = resolve('packages/plugins/registry/tests/integration/app');
const out = await mkdtemp(join(tmpdir(), 'bench-'));
const child = Bun.spawn([process.execPath, sceneBuilder, '--out', out, '--entry', 'fixtures/find-scene.tsx'], {
  cwd: dir,
  stdout: 'pipe',
  stderr: 'inherit',
});
await child.exited;
const css = await readFile(join(out, 'app.css'), 'utf8');
const js = await readFile(join(out, 'app.js'), 'utf8');
const min = new Bun.Transpiler({
  loader: 'js',
  minifyWhitespace: true,
  minify: { whitespace: true, syntax: true, identifiers: true },
} as never).transformSync(js);
console.log('css', css.length, 'js', js.length, 'min js', min.length);
const page = (style: string, script: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${style}</head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="${script}"></script></body></html>`;
const cache = { 'cache-control': 'public, max-age=31536000, immutable' };
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: request => {
    const url = new URL(request.url);
    if (url.pathname === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
    if (url.pathname === '/cached.js')
      return new Response(js, { headers: { 'content-type': 'text/javascript', ...cache } });
    if (url.pathname === '/min.js')
      return new Response(min, { headers: { 'content-type': 'text/javascript', ...cache } });
    if (url.pathname === '/app.css') return new Response(css, { headers: { 'content-type': 'text/css', ...cache } });
    if (url.pathname === '/nocss')
      return new Response(page('', '/cached.js'), { headers: { 'content-type': 'text/html' } });
    if (url.pathname === '/linked')
      return new Response(page('<link rel="stylesheet" href="/app.css">', '/cached.js'), {
        headers: { 'content-type': 'text/html' },
      });
    if (url.pathname === '/linkedmin')
      return new Response(page('<link rel="stylesheet" href="/app.css">', '/min.js'), {
        headers: { 'content-type': 'text/html' },
      });
    return new Response(page(`<style>${css}</style>`, '/app.js'), { headers: { 'content-type': 'text/html' } });
  },
});
const origin = server.url.origin;
const N = Number(process.env.N ?? 24);
const measure = async (label: string, browser: Browser, path: string, how: { route: boolean; reuse: boolean }) => {
  const goto: number[] = [];
  const ready: number[] = [];
  const setup: number[] = [];
  let context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  let tab = await context.newPage();
  if (how.route)
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
  for (let i = 0; i < N; i += 1) {
    const a = performance.now();
    if (!how.reuse) {
      await context.close();
      context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      if (how.route)
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
      tab = await context.newPage();
    }
    const b = performance.now();
    await tab.goto(`${origin}${path}?case=results&n=${i}`);
    const c = performance.now();
    await tab.waitForSelector('[data-find-row]', { timeout: 20_000 });
    const d = performance.now();
    if (i > 0) {
      setup.push(b - a);
      goto.push(c - b);
      ready.push(d - c);
    }
  }
  await context.close();
  const med = (list: number[]) => (list.sort((x, y) => x - y)[Math.floor(list.length / 2)] ?? 0).toFixed(0);
  console.log(
    `${label.padEnd(58)} new page ${med(setup).padStart(4)}  goto ${med(goto).padStart(4)}  ready ${med(ready).padStart(4)}  total ${(Number(med(setup)) + Number(med(goto)) + Number(med(ready))).toString().padStart(5)} ms`,
  );
};
const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium') ?? '';
for (const [name, args] of [
  ['default flags', []],
  ['no GPU process', ['--disable-gpu']],
  ['blink image/font off-main', ['--disable-features=PaintHolding']],
] as const) {
  const browser = await chromium.launch({ executablePath, headless: true, args: [...args] });
  console.log(`-- ${name} (${browser.version()})`);
  await measure('today: route + inline css + uncached js + new context', browser, '/', { route: true, reuse: false });
  if (name === 'default flags') {
    await measure('no route', browser, '/', { route: false, reuse: false });
    await measure('no route, linked css + cached js, new context', browser, '/linked', { route: false, reuse: false });
    await measure('no route, linked css + cached js, SAME page', browser, '/linked', { route: false, reuse: true });
    await measure('route + linked css + cached js, SAME page', browser, '/linked', { route: true, reuse: true });
    await measure('today but SAME page', browser, '/', { route: true, reuse: true });
    await measure('no css at all, SAME page (what the css costs)', browser, '/nocss', { route: false, reuse: true });
  }
  await browser.close();
}
server.stop(true);
