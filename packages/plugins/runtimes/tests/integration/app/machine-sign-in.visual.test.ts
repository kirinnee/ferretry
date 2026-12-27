/**
 * ADD A RUNTIME for a tool whose own CLI holds the machine's sign-in (Antigravity's shape), in a real browser over the REAL
 * Runtimes daemon with no login record on the machine, on a phone: the picker offers it by what the machine says of it, a runtime is
 * made with no login, and a second one is never offered. (The rest of the old matrix is deleted.)
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import { machineSignInWorld } from './fixtures/machine-sign-in-world.ts';

setDefaultTimeout(60_000);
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
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  for (const pending of worlds.values()) await (await pending).close();
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

it('offers Antigravity with no login on the machine, makes one runtime with no login, and offers the tool again for a second (390, light)', async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: 'light',
    reducedMotion: 'reduce',
    isMobile: true,
    hasTouch: true,
  });
  const origin = server.url.origin;
  const query = new URLSearchParams({ theme: 'studio-light', case: crypto.randomUUID() });
  try {
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.setDefaultTimeout(10_000);
    await page.goto(`${origin}/?${query}`);
    // The page is opened on the agent (add:antigravity). The account rows are radios: the machine's own sign-in is the one offered.
    await page.waitForSelector('[data-add-runtime-account]');
    // No login exists, yet the page does not say so: the machine's own sign-in is what is picked.
    expect(await page.locator('[data-add-runtime-no-logins]').count()).toBe(0);
    expect(await page.locator('[data-add-runtime-account]').first().textContent()).toContain(
      'Uses the sign-in this computer already has',
    );
    expect(await page.locator('[data-add-runtime-account]').first().textContent()).toContain('Antigravity');
    expect(await page.locator('[data-add-runtime-shared-account]').count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const state = async () => await (await context.request.get(`${origin}/state?${query}`)).json();
    expect((await state()).runtimes).toEqual([]);
    await page.click('[data-change-submit]');
    await page.waitForSelector('[data-add-runtime-done]');
    const after = await state();
    expect(after.runtimes).toHaveLength(1);
    expect(after.loginChanges, 'no login was made or changed for it').toEqual([]);
    // The ready page: it says the runtime is ready and offers to start a ferret on it.
    expect(await page.locator('[data-add-runtime-done]').textContent()).toContain('is ready');
    expect(await page.locator('[data-add-runtime-start]').count()).toBe(1);
    // A second one is allowed: the same page offers the tool again, and says the two share the account.
    await page.reload();
    await page.waitForSelector('[data-add-runtime-account]');
    expect(await page.locator('[data-add-runtime-no-logins]').count()).toBe(0);
    expect(await page.locator('[data-add-runtime-shared-account]').textContent()).toContain(
      'will both use this account and share its limits',
    );
    expect(errors, 'no console error').toEqual([]);
  } finally {
    await context.close();
  }
});
