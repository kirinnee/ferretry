/**
 * EXPERIMENT ONLY (scratch branch exp/speed-experiments): where do a browser test's seconds go?
 *
 * Preloaded after the browser support. Records every Playwright protocol call (type.method, count, summed ms), every scene
 * build / scene server child, and Bun.sleep; writes one JSON per test process into FY_TEST_PROFILE_DIR. With
 * FY_TEST_EXP_CLOCK=1 it also replaces `page.waitForTimeout(ms)` by moving the PAGE's clock `ms` forward.
 */
import { afterAll } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { type Browser, chromium, type Frame } from 'playwright-core';
import { pageClock } from './virtual-time.ts';

const dir = process.env.FY_TEST_PROFILE_DIR ?? '';
const virtual = process.env.FY_TEST_EXP_CLOCK === '1';
const born = performance.now();
type Cell = { n: number; ms: number; asked?: number };
const rpc: Record<string, Cell> = {};
const other: Record<string, Cell> = {};
const add = (into: Record<string, Cell>, key: string, ms: number, asked?: number): void => {
  const cell = (into[key] ??= { n: 0, ms: 0 });
  cell.n += 1;
  cell.ms += ms;
  if (asked !== undefined) cell.asked = (cell.asked ?? 0) + asked;
};

interface Wire {
  sendMessageToServer(
    object: { _type: string },
    method: string,
    params: Record<string, unknown>,
    options: unknown,
  ): Promise<unknown>;
}
const connection = (chromium as unknown as { _connection: Wire })._connection;
const send = connection.sendMessageToServer.bind(connection);
let active = 0;
let busyFrom = 0;
let busy = 0;
connection.sendMessageToServer = async (object, method, params, options) => {
  if (method === '__waitInfo__') return send(object, method, params, options);
  const from = performance.now();
  if (virtual && method === 'waitForTimeout') {
    const asked = Number(params.waitTimeout);
    try {
      const page = (object as unknown as Frame).page();
      await Promise.all(
        page.frames().map(frame =>
          frame.evaluate(async ms => {
            const time = (window as unknown as { __fyTime?: { settle(ms: number): Promise<void> } }).__fyTime;
            if (time === undefined) throw new Error('no page clock');
            await time.settle(ms);
          }, asked),
        ),
      );
      add(other, 'virtualWait', performance.now() - from, asked);
      return undefined;
    } catch {
      add(other, 'virtualFellBack', performance.now() - from, asked);
    }
  }
  if (active++ === 0) busyFrom = from;
  try {
    return await send(object, method, params, options);
  } finally {
    const to = performance.now();
    if (--active === 0) busy += to - busyFrom;
    add(
      rpc,
      `${object._type}.${method}`,
      to - from,
      method === 'waitForTimeout' ? Number(params.waitTimeout) : undefined,
    );
  }
};

const flags = (process.env.FY_TEST_EXP_CHROME_ARGS ?? '').split(' ').filter(Boolean);
const lightPage = process.env.FY_TEST_EXP_PAGE === '1';
/** Test files that keep real time (their subject IS time, a worker or a real journey): FY_TEST_EXP_REALTIME, comma separated. */
const realTime = (process.env.FY_TEST_EXP_REALTIME ?? '').split(',').filter(Boolean);
{
  const launch = chromium.launch.bind(chromium);
  chromium.launch = async options => {
    // With the light page nothing but loopback is reachable by construction, so no request needs to be intercepted.
    const guard = lightPage ? ['--proxy-server=socks5://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost'] : [];
    const browser: Browser = await launch({ ...options, args: [...(options?.args ?? []), ...flags, ...guard] });
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async options => {
      const caller = new Error('caller').stack ?? '';
      const context = await newContext(options);
      if (virtual && !realTime.some(file => caller.includes(file))) await context.addInitScript(pageClock);
      if (lightPage) {
        const route = context.route.bind(context);
        context.route = (async (url: unknown, handler: { toString(): string }, more?: unknown) => {
          const text = handler.toString().replace(/\s+/g, ' ');
          // The standard "only this scene's own server" guard, and nothing else: the dead proxy does its job.
          if (url === '**/*' && /origin.*continue\(\).*abort\(\)/.test(text) && !/fulfill|await (?!route)/.test(text))
            return;
          return route(url as string, handler as never, more as never);
        }) as typeof context.route;
      }
      return context;
    };
    return browser;
  };
}
if (lightPage) {
  // A scene page inlines 1.5 MB of CSS and re-downloads 2.7 MB of script on every load. Serve both as cacheable files.
  const serve = Bun.serve.bind(Bun);
  const sheets = new Map<string, string>();
  (Bun as { serve: unknown }).serve = (options: { fetch?: (...a: unknown[]) => unknown }) => {
    if (typeof options.fetch !== 'function') return serve(options as never);
    const fetch = options.fetch;
    return serve({
      ...options,
      async fetch(this: unknown, request: Request, ...rest: unknown[]) {
        const path = new URL(request.url).pathname;
        const sheet = /^\/__sheet\/(\w+)\.css$/.exec(path)?.[1];
        if (sheet !== undefined)
          return new Response(sheets.get(sheet), {
            headers: { 'content-type': 'text/css', 'cache-control': 'public, max-age=31536000, immutable' },
          });
        const response = (await fetch.call(this, request, ...rest)) as Response | undefined;
        const type = response?.headers.get('content-type') ?? '';
        if (response === undefined || response.status !== 200) return response;
        if (type.includes('javascript') && !response.headers.has('cache-control')) {
          response.headers.set('cache-control', 'public, max-age=31536000, immutable');
          return response;
        }
        if (!type.includes('text/html') || response.headers.has('content-security-policy')) return response;
        const html = await response.text();
        const small = html.replace(/<style>([\s\S]*?)<\/style>/g, (whole, css: string) => {
          if (css.length < 100_000) return whole;
          const id = Bun.hash(css).toString(36);
          sheets.set(id, css);
          return `<link rel="stylesheet" href="/__sheet/${id}.css">`;
        });
        return new Response(small, { status: response.status, headers: response.headers });
      },
    } as never);
  };
}

const spawn = Bun.spawn.bind(Bun);
try {
  (Bun as { spawn: unknown }).spawn = (...args: Parameters<typeof Bun.spawn>) => {
    const child = (spawn as (...a: unknown[]) => ReturnType<typeof Bun.spawn>)(...args);
    const first = args[0] as unknown;
    const cmd = Array.isArray(first) ? first : ((first as { cmd?: string[] })?.cmd ?? []);
    const kind = cmd.some(part => String(part).endsWith('build-scene.ts'))
      ? 'sceneBuild'
      : cmd.some(part => String(part).endsWith('serve-scene.ts'))
        ? 'sceneServer'
        : 'otherSpawn';
    const from = performance.now();
    void child.exited.then(() => add(other, kind, performance.now() - from)).catch(() => {});
    return child;
  };
  const sleep = Bun.sleep.bind(Bun);
  (Bun as { sleep: unknown }).sleep = async (ms: number | Date) => {
    const from = performance.now();
    await sleep(ms);
    add(other, 'bunSleep', performance.now() - from);
  };
} catch (error) {
  add(other, `patchFailed:${String(error)}`, 0);
}

afterAll(() => {
  if (dir === '') return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    `${dir}/${process.env.FY_TEST_PROFILE_NAME ?? process.pid}.json`,
    JSON.stringify({ wall: performance.now() - born, rpcBusy: busy, rpc, other }),
  );
});
