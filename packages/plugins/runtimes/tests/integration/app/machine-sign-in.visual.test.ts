/**
 * ADD A RUNTIME for a tool whose own CLI holds the machine's sign-in (Antigravity's shape), in a real browser over the REAL
 * Runtimes daemon with no login record on the machine: the picker offers it by what the machine says of it, a runtime is made
 * with no login, and a second one is never offered. 390 and 1440, light and dark, the default look and the roundest.
 *
 * Set `FY_MACHINE_SIGN_IN_SHOTS_DIR` to keep `<look>-<viewport>-<scheme>-<case>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cells,
  describeRoundMisses,
  roundSafeMisses,
  sceneBuilder,
  sharedChromium,
} from '@ferretry/app/testing/browser';
import { machineSignInWorld } from './fixtures/machine-sign-in-world.ts';

setDefaultTimeout(60_000);
const shots = process.env.FY_MACHINE_SIGN_IN_SHOTS_DIR;
let directory = '';
let server: ReturnType<typeof Bun.serve>;
let browser: Awaited<ReturnType<typeof sharedChromium>>;
const worlds = new Map<string, ReturnType<typeof machineSignInWorld>>();
const worldFor = (query: URLSearchParams) => {
  const key = query.get('case') ?? 'manual';
  let pending = worlds.get(key);
  if (pending === undefined) {
    pending = machineSignInWorld();
    worlds.set(key, pending);
  }
  return pending;
};

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'machine-sign-in-browser-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/machine-sign-in-scene.tsx'],
    { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exit !== 0) throw new Error(`machine sign-in scene build failed: ${stderr}\n${stdout}`);
  const built = JSON.parse(stdout.trim().split('\n').at(-1)!) as { css: string; js: string };
  const [css, js] = await Promise.all([readFile(built.css, 'utf8'), readFile(built.js, 'utf8')]);
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const url = new URL(request.url);
      if (url.pathname === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (url.pathname === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      const world = await worldFor(url.searchParams);
      if (url.pathname === '/state') return Response.json(world.state());
      if (url.pathname !== '/rpc') return new Response('not here', { status: 404 });
      const input = (await request.json()) as {
        route: string;
        init?: { params?: Record<string, string>; body?: unknown };
      };
      try {
        return Response.json({ ok: true, answer: await world.call(input.route, input.init) });
      } catch (error) {
        const detail = error as Error & { code?: string; status?: number; body?: unknown };
        return Response.json({
          ok: false,
          message: detail.message,
          code: detail.code,
          status: detail.status,
          body: detail.body,
        });
      }
    },
  });
  browser = await sharedChromium();
  if (shots !== undefined) await mkdir(shots, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  for (const pending of worlds.values()) await (await pending).close();
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

// studio is the default rounding; neumorphism (afterglow) is the highest.
const looks = [
  { style: 'studio', palette: 'studio' },
  { style: 'neumorphism', palette: 'afterglow' },
] as const;
/**
 * One row per look x width x scheme. The sample (`cells`) takes the FIRST phone-light and the FIRST desktop-dark row: the two roundest
 * looks lead, one each; `FY_VISUAL_GRID=full` (nightly) runs all twelve. The three modes (new, add, pin) are states: all run in each cell.
 */
const roundest = (style: string) => looks.find(look => look.style === style) as (typeof looks)[number];
const GRID = [
  { look: roundest('neumorphism'), width: 390, scheme: 'light' as const },
  { look: roundest('neumorphism'), width: 1440, scheme: 'dark' as const },
  ...looks.flatMap(look =>
    [390, 1440].flatMap(width => (['light', 'dark'] as const).map(scheme => ({ look, width, scheme }))),
  ),
].filter(
  (row, at, all) => all.findIndex(o => o.look === row.look && o.width === row.width && o.scheme === row.scheme) === at,
);
for (const { look, width, scheme } of cells(GRID, { sample: ['look'] }))
  describe(`Add runtime, machine sign-in: ${look.style} ${width} ${scheme}`, () => {
    it('offers Antigravity with no login on the machine, makes one runtime with no login, and offers none again', async () => {
      const context = await browser.newContext({
        viewport: { width, height: width === 390 ? 844 : 900 },
        colorScheme: scheme,
        reducedMotion: 'reduce',
        ...(width === 390 ? { isMobile: true, hasTouch: true } : {}),
      });
      const origin = server.url.origin;
      const query = new URLSearchParams({ theme: `${look.palette}-${scheme}`, case: crypto.randomUUID() });
      try {
        await context.route('**/*', route =>
          new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
        );
        const page = await context.newPage();
        page.on('pageerror', error => console.error('machine sign-in scene:', error.message));
        page.setDefaultTimeout(10_000);
        await page.goto(`${origin}/?${query}`);
        await page.evaluate(style => (document.documentElement.dataset.style = style), look.style);
        await page.waitForSelector('[data-add-runtime-login-sub]');
        // No login exists, yet the page does not say so: the machine's own sign-in is what is picked.
        expect(await page.locator('[data-add-runtime-no-logins]').count()).toBe(0);
        expect(await page.locator('[data-add-runtime-login-sub]').textContent()).toContain(
          'Signs in on this machine through agy',
        );
        expect(await page.locator('[data-add-runtime-intro]').textContent()).toContain('signs in once');
        expect(await page.locator('#add-runtime-login').textContent()).toContain('Antigravity');
        await page.waitForSelector('[data-create-plain-profile]');
        await page.evaluate(async () => await document.fonts.ready);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        const misses = await roundSafeMisses(page);
        expect(misses, describeRoundMisses(misses)).toEqual([]);
        if (shots !== undefined)
          await page.screenshot({
            path: join(shots, `${look.style}-${width}-${scheme}-picker.png`),
            fullPage: true,
          });
        const state = async () => await (await context.request.get(`${origin}/state?${query}`)).json();
        expect((await state()).runtimes).toEqual([]);
        await page.check('[data-create-plain-profile]');
        await page.click('[data-change-submit]');
        await page.waitForSelector('[data-native-runtime-review]');
        await page.click('[data-change-submit]');
        await page.waitForSelector('[data-add-runtime-done]');
        const after = await state();
        expect(after.runtimes).toHaveLength(1);
        if (shots !== undefined)
          await page.screenshot({
            path: join(shots, `${look.style}-${width}-${scheme}-made.png`),
            fullPage: true,
          });
        // One per machine: the same page offers it no more.
        await page.reload();
        await page.waitForSelector('[data-add-runtime-no-logins]');
        expect(await page.locator('[data-add-runtime-login-sub]').count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });
