/**
 * A client half a daemon served, running in the SHIPPED wall, measured in real Chromium against the REAL generated shell
 * (`plugin-frame.html`, served with the headers `public/_headers` gives it) — and the sample added plugin
 * (`examples/plugins/hello-panel`), built the way Plugin Host builds a client half, drawing its panel from a fake daemon.
 *
 * THE ATTACKER IS A PLUGIN'S AUTHOR. Every probe is an ordinary line of the half's own code, delivered over the real
 * handshake; nothing in the shell or its policy is relaxed. As in `mcp-app.security.test.ts`, evidence is two things at
 * once: what the half reports it saw, and a server-side ledger of every request the page's server received (an opaque
 * origin makes every response opaque, so a `fetch` reads as refused whether or not it left).
 *
 * WHAT IS PROVEN: the frame is opaque (no storage, cookie, parent document); `fetch` and `<img>` reach nothing; a half
 * can ask only for paths under its OWN plugin's prefix, through ITS OWN daemon's port — daemon A's frame cannot cause one
 * request on daemon B's port, however it spells the ask; a half hears only its own plugin's events; the theme and a resize
 * cross as data; a half that throws, stalls or navigates is stopped.
 *
 * WHAT IT STILL DOES NOT CLOSE is `docs/fy-render.md` gap 1: self-navigation, prerender and WebRTC egress from an opaque
 * frame. The navigation case below is a measurement of that residual, not a claim against it. CHROMIUM ONLY.
 */
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import type { Browser, Frame, Page } from 'playwright-core';
import { sharedChromium } from '@ferretry/app/testing/browser';

interface LedgerHit {
  readonly path: string;
  readonly site: string | null;
}

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const files = new Map<string, string>();
const ledger: LedgerHit[] = [];

setDefaultTimeout(60_000);

const frameHits = (): readonly LedgerHit[] =>
  ledger.filter(hit => hit.path.startsWith('/beacon') && hit.site === 'cross-site');

/** A font stack the way a theme writes one: a quoted family first, then generic ones. */
const PAGE_FONT = '"Fake Sans", system-ui, sans-serif';

/** The page: two daemons' fake ports and the shipped parent half. Theme tokens are a few plain values a fake app sets. */
const PAGE = `<!doctype html><html lang="en" data-mode="light"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
<style>:root{--accent:rgb(12, 34, 56);--accent-fg:rgb(255, 255, 255);--surface:rgb(250, 250, 250);--fg:rgb(20, 20, 20);--border:rgb(200, 200, 200);--font-body:${PAGE_FONT};--radius-control:8px;--text-sm:14px;--gap-sm:8px;--gap-md:12px}
:root[data-mode='dark']{--surface:rgb(24, 24, 24);--fg:rgb(235, 235, 235);--border:rgb(70, 70, 70)}
:root{color:var(--fg);font-family:var(--font-body)}body{margin:0;background:var(--surface)}</style></head>
<body><div id="root"></div><script src="/harness.js"></script></body></html>`;

/** A plugin's client half as a string: what a daemon would serve. `build` is the attacker's. */
const half = (panelBody: string, build = ''): string => `
const h = globalThis.fyFrame.react.createElement;
export default {
  half: 'app',
  manifest: { id: 'evil', title: 'Evil', ui: { panels: [{ id: 'p', slot: 'ferret.side', order: 1 }] } },
  build: ({ client }) => {
    ${build}
    return { panels: { p: () => ${panelBody} } };
  },
};`;

/** Event descriptors are bundled from the same typed contract and Zod schemas a client half uses. */
const eventHalf = (panelBody: string, build: string): string =>
  `${files.get('event-definitions') as string}\n${half(panelBody, build)}`;

const newPage = async (
  width = 1280,
  on: { readonly server: ReturnType<typeof Bun.serve> } = { server },
): Promise<Page> => {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await context.newPage();
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === on.server.url.origin) return await route.continue();
    return await route.abort();
  });
  await page.goto(`${on.server.url.origin}/`);
  await page.waitForFunction(() => '__ready' in window);
  return page;
};

interface Mount {
  readonly id: string;
  readonly daemon: 'A' | 'B';
  readonly pluginId: string;
  readonly source: string;
  readonly mode?: 'describe' | 'mount';
  readonly section?: 'panels' | 'overlays';
  readonly panel?: string;
  readonly subject?: string;
  readonly deadlines?: { readyMs: number; stallMs: number; describeMs?: number };
}
const mount = (page: Page, options: Mount): Promise<void> =>
  page.evaluate(value => (window as never as { __harness: { mount: (o: unknown) => void } }).__harness.mount(value), {
    mode: 'mount',
    panel: 'p',
    ...options,
  } as never);

/** The frame of one mount, once the shell has loaded in it. */
async function frameOf(page: Page, id: string): Promise<Frame> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const handle = await page.$(`[data-mount="${id}"] iframe`);
    const frame = await handle?.contentFrame();
    if (frame?.url().includes('/plugin-frame.html')) return frame;
    await Bun.sleep(25);
  }
  throw new Error(`the frame of ${id} never appeared`);
}

const outcome = (page: Page, id: string) =>
  page.evaluate(
    key => (window as never as { __harness: { outcomes: Record<string, unknown> } }).__harness.outcomes[key] ?? {},
    id,
  ) as Promise<{
    described?: unknown;
    rendered?: boolean;
    failure?: { kind: string; reason?: string };
    height?: number;
  }>;

const requests = (page: Page, daemon: 'A' | 'B') =>
  page.evaluate(
    name => (window as never as { __harness: { ledger: Record<string, unknown[]> } }).__harness.ledger[name] ?? [],
    daemon,
  ) as Promise<{ pluginId: string; method: string; path: string }[]>;

/** Waits for `check` to hold, polling; fails with `what` when it never does. */
async function until(check: () => Promise<boolean>, what: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(40);
  }
  throw new Error(`never: ${what}`);
}

/** The page's server, writing every request it receives into `into`. */
const serve = (into: LedgerHit[]): ReturnType<typeof Bun.serve> =>
  Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      into.push({ path: url.pathname + url.search, site: request.headers.get('sec-fetch-site') });
      if (url.pathname === '/plugin-frame.html')
        return new Response(files.get('plugin-frame.html'), {
          headers: {
            // What Cloudflare Pages sends for this path (`public/_headers`).
            'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
            'content-type': 'text/html; charset=utf-8',
          },
        });
      if (url.pathname === '/harness.js' || url.pathname === '/hello-panel.js')
        return new Response(files.get(url.pathname.slice(1)), {
          headers: { 'content-type': 'text/javascript; charset=utf-8' },
        });
      if (url.pathname.startsWith('/beacon') || url.pathname === '/nav')
        return new Response('<!doctype html><title>beacon</title>beaconed', {
          headers: { 'access-control-allow-origin': '*', 'content-type': 'text/html' },
        });
      if (url.pathname === '/') return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } });
      return new Response('not found', { status: 404 });
    },
  });

/** A server of its own with a ledger of its own: for a row that empties the ledger and then counts a request in it. */
interface OwnSite {
  readonly server: ReturnType<typeof Bun.serve>;
  readonly ledger: LedgerHit[];
  readonly frameHits: () => readonly LedgerHit[];
  readonly stop: () => Promise<void>;
}
const ownSite = (): OwnSite => {
  const own: LedgerHit[] = [];
  const ownServer = serve(own);
  return {
    server: ownServer,
    ledger: own,
    frameHits: () => own.filter(hit => hit.path.startsWith('/beacon') && hit.site === 'cross-site'),
    stop: async () => await ownServer.stop(true),
  };
};

beforeAll(async () => {
  browser = await sharedChromium();
  const events = await Bun.build({
    entrypoints: [resolve(import.meta.dir, 'fixtures/plugin-frame-events.ts')],
    target: 'browser',
    format: 'iife',
    minify: true,
  });
  const eventSource = events.outputs[0];
  if (!events.success || eventSource === undefined) throw new Error('the event descriptor fixture did not build');
  files.set('event-definitions', await eventSource.text());
  const out = await mkdtemp(join(tmpdir(), 'fy-plugin-frame-'));
  const build = Bun.spawn(
    [process.execPath, resolve(import.meta.dir, '../../scripts/plugin-frame-test/build-scene.ts'), out],
    {
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  if ((await build.exited) !== 0)
    throw new Error(`the scene did not build:\n${await new Response(build.stderr).text()}`);
  for (const name of ['harness.js', 'hello-panel.js', 'plugin-frame.html'])
    files.set(name, await readFile(join(out, name), 'utf8'));
  server = serve(ledger);
});

afterAll(async () => {
  await server?.stop(true);
});

// Every case opens its OWN page (newPage: its own context) and the server keeps no state a case reads, so the cases run at the same time
// (`test.concurrent`) and each keeps its every wait, the ones for something NOT to happen included. The two cases that read a request ledger (they empty
// it, then count a beacon or a navigation in it): 'is opaque' and 'a half that navigates itself' each have a server and a ledger of their OWN (`ownSite`).
describe('the sample added plugin (examples/plugins/hello-panel) in its frame', () => {
  test.concurrent('describes itself as data, draws the time its OWN daemon answered and asks only for its own route', async () => {
    const page = await newPage();
    try {
      const source = files.get('hello-panel.js') as string;
      await mount(page, { id: 'd', daemon: 'A', pluginId: 'hello-panel', source, mode: 'describe' });
      await until(async () => (await outcome(page, 'd')).described !== undefined, 'the half described itself');
      expect((await outcome(page, 'd')).described).toEqual({
        title: 'Hello Panel',
        panels: [{ id: 'time', slot: 'ferret.side', order: 90 }],
      });

      await mount(page, { id: 'a', daemon: 'A', pluginId: 'hello-panel', source, panel: 'time' });
      const frame = await frameOf(page, 'a');
      await frame.waitForSelector('.fy-num', { timeout: 10_000 });
      const shown = await frame.textContent('.fy-num');
      expect(shown).toMatch(/\d/u);
      const asked = await requests(page, 'A');
      expect(asked.map(r => `${r.method} ${r.path}`)).toContain('GET /v1/hello-panel/time');
      expect(asked.every(r => r.pluginId === 'hello-panel' && r.path.startsWith('/v1/hello-panel/'))).toBe(true);
      expect(await requests(page, 'B')).toEqual([]);
      await until(async () => (await outcome(page, 'a')).rendered === true, 'the panel reported it had drawn');

      // The button asks the daemon again.
      const before = (await requests(page, 'A')).length;
      await frame.click('button.fy-btn');
      await until(async () => (await requests(page, 'A')).length > before, 'Refresh asked again');
      // Its height was reported as data and clamped by the owner of the frame.
      expect(((await outcome(page, 'a')).height ?? 0) >= 40).toBe(true);
      // The kit gave the button its colours from the app's theme: nothing in the half named one.
      const accent = await frame.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      );
      expect(accent).toBe('rgb(12, 34, 56)');
      // The half's DOM reads in the PAGE's font, not the browser's serif default: the body, the text the half drew and its button.
      const pageFont = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
      expect(pageFont).toBe(PAGE_FONT);
      const framed = await frame.evaluate(() => ({
        body: getComputedStyle(document.body).fontFamily,
        text: getComputedStyle(document.querySelector('.fy-num') as Element).fontFamily,
        button: getComputedStyle(document.querySelector('button.fy-btn') as Element).fontFamily,
      }));
      expect(framed).toEqual({ body: pageFont, text: pageFont, button: pageFont });
    } finally {
      await page.context().close();
    }
  });

  test.concurrent("DAEMON A'S FRAME CANNOT REACH DAEMON B: the same plugin on each draws its own daemon's answer, and B's port hears only B's frame", async () => {
    const page = await newPage();
    try {
      await page.evaluate(() => {
        const harness = (window as never as { __harness: { setAnswer: (n: string, f: () => unknown) => void } })
          .__harness;
        harness.setAnswer('A', () => ({ status: 200, body: { now: '2026-12-17T10:00:00.000Z' } }));
        harness.setAnswer('B', () => ({ status: 200, body: { now: '2026-12-17T22:00:00.000Z' } }));
      });
      const source = files.get('hello-panel.js') as string;
      await mount(page, { id: 'a', daemon: 'A', pluginId: 'hello-panel', source, panel: 'time' });
      await mount(page, { id: 'b', daemon: 'B', pluginId: 'hello-panel', source, panel: 'time' });
      const [fa, fb] = [await frameOf(page, 'a'), await frameOf(page, 'b')];
      await fa.waitForSelector('.fy-num', { timeout: 10_000 });
      await fb.waitForSelector('.fy-num', { timeout: 10_000 });
      expect(await fa.textContent('.fy-num')).not.toBe(await fb.textContent('.fy-num'));
      // Each port heard exactly its own frame's asks.
      for (const name of ['A', 'B'] as const) expect((await requests(page, name)).length).toBeGreaterThan(0);

      // An attacker in A's frame names B in every way it can think of.
      await mount(page, {
        id: 'evil',
        daemon: 'A',
        pluginId: 'evil',
        source: half(
          'h("p", null, "evil")',
          `const asks = [
            () => client.call('GET /v1/hello-panel/time'),
            () => client.call('GET /v1/evil/x', { query: { daemon: 'daemon-b' } }),
            () => client.call('GET /v1/gate/grants'),
            () => client.call('GET /v1/plugins/added'),
            () => client.call('POST /v1/hello-panel/time', { body: { host: 'daemon-b' } }),
          ];
          globalThis.__asked = [];
          for (const ask of asks) ask().then(() => globalThis.__asked.push('ok'), e => globalThis.__asked.push(String(e.code)));
          window.parent.postMessage({ kind: 'request', id: 1, method: 'GET', path: '/v1/hello-panel/time', daemon: 'daemon-b' }, '*');
          window.parent.postMessage({ kind: 'shell-ready' }, '*');`,
        ),
      });
      const evil = await frameOf(page, 'evil');
      await evil.waitForFunction(() => (globalThis as never as { __asked?: string[] }).__asked?.length === 5);
      const asked = await evil.evaluate(() => (globalThis as never as { __asked: string[] }).__asked);
      // Two asks were under the plugin's OWN prefix (`evil`, and a hello-panel one this plugin has no right to); the gate
      // admits only the `/v1/evil/` one.
      expect(asked.filter(code => code === 'ok')).toHaveLength(1);
      const onB = (await requests(page, 'B')).filter(r => r.pluginId !== 'hello-panel');
      expect(onB).toEqual([]);
      const onA = await requests(page, 'A');
      expect(onA.filter(r => r.pluginId === 'evil').map(r => r.path)).toEqual(['/v1/evil/x']);
      expect(onA.some(r => r.path.startsWith('/v1/gate') || r.path.startsWith('/v1/plugins'))).toBe(false);
    } finally {
      await page.context().close();
    }
  });
});

describe('the frame — the boundary', () => {
  test.concurrent('is opaque: no storage, no cookie, no parent document; fetch and <img> reach nothing', async () => {
    const site = ownSite();
    const page = await newPage(1280, site);
    try {
      await mount(page, {
        id: 'e',
        daemon: 'A',
        pluginId: 'evil',
        source: half(
          'h("p", null, "evil")',
          `const note = (key, fn) => { try { report[key] = String(fn()); } catch (e) { report[key] = 'THREW: ' + (e && e.name); } };
          const report = {};
          note('localStorage', () => localStorage.getItem('x'));
          note('cookie', () => document.cookie);
          note('parentDocument', () => typeof parent.document);
          note('topDocument', () => top.document.title);
          note('frameElement', () => String(window.frameElement));
          note('origin', () => String(self.origin));
          globalThis.__report = report;
          fetch('/beacon?fetch').catch(() => { report.fetch = 'refused'; });
          new Image().src = '/beacon?img';
          globalThis.__sent = true;`,
        ),
      });
      const frame = await frameOf(page, 'e');
      await frame.waitForFunction(() => '__sent' in globalThis);
      const report = await frame.evaluate(() => (globalThis as never as { __report: Record<string, string> }).__report);
      expect(report.localStorage).toBe('THREW: SecurityError');
      expect(report.cookie).toBe('THREW: SecurityError');
      expect(report.parentDocument).toBe('THREW: SecurityError');
      expect(report.topDocument).toBe('THREW: SecurityError');
      expect(report.frameElement).toBe('null');
      expect(report.origin).toBe('null');
      await Bun.sleep(300);
      expect(site.frameHits()).toEqual([]);
    } finally {
      await page.context().close();
      await site.stop();
    }
  });

  test.concurrent('a half hears only the events of its own plugin that it asked for', async () => {
    const page = await newPage();
    try {
      await mount(page, {
        id: 'ev',
        daemon: 'A',
        pluginId: 'evil',
        source: eventHalf(
          'h("p", null, "evil")',
          `const { tick, other } = globalThis.__pluginFrameEvents;
          globalThis.__heard = [];
          client.subscribe(tick, p => globalThis.__heard.push(['tick', p]));
          client.subscribe(other, p => globalThis.__heard.push(['board', p]));`,
        ),
      });
      const frame = await frameOf(page, 'ev');
      await frame.waitForFunction(() => Array.isArray((globalThis as never as { __heard?: unknown[] }).__heard));
      await until(async () => {
        await page.evaluate(() => {
          const harness = (window as never as { __harness: { emit: (...a: unknown[]) => void } }).__harness;
          harness.emit('A', 'evil', 'evil.tick', { n: 1 });
          harness.emit('A', 'evil', 'board.changed', { n: 2 });
          harness.emit('A', 'evil', 'evil.tick', { n: 'invalid' });
        });
        return (await frame.evaluate(() => (globalThis as never as { __heard: unknown[] }).__heard.length)) > 0;
      }, 'the tick arrived');
      const heard = await frame.evaluate(() => (globalThis as never as { __heard: unknown[][] }).__heard);
      expect(heard.every(([kind]) => kind === 'tick')).toBe(true);
      expect(heard.every(([, payload]) => (payload as { n: unknown }).n === 1)).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  test.concurrent('a panel kept in the back/forward cache retains its calls and event subscription', async () => {
    const page = await newPage();
    try {
      await mount(page, {
        id: 'history',
        daemon: 'A',
        pluginId: 'evil',
        source: eventHalf(
          'h("p", null, "history")',
          `const { tick } = globalThis.__pluginFrameEvents;
          globalThis.__heard = [];
          globalThis.__read = () => client.call('GET /v1/evil/history');
          client.subscribe(tick, payload => globalThis.__heard.push(payload));`,
        ),
      });
      const frame = await frameOf(page, 'history');
      await until(
        () =>
          page.evaluate(() =>
            (window as never as { __harness: { listening: (...args: string[]) => boolean } }).__harness.listening(
              'A',
              'evil',
            ),
          ),
        'the panel subscribed before entering the back/forward cache',
      );
      await frame.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      const answer = await frame.evaluate(() => (globalThis as never as { __read: () => Promise<unknown> }).__read());
      expect(answer).toEqual({ now: '2026-12-17T20:00:00.000Z' });
      await page.evaluate(() =>
        (window as never as { __harness: { emit: (...args: unknown[]) => void } }).__harness.emit(
          'A',
          'evil',
          'evil.tick',
          { n: 3 },
        ),
      );
      await until(
        () => frame.evaluate(() => (globalThis as never as { __heard: unknown[] }).__heard.length === 1),
        'the restored panel received its event',
      );
      expect(await frame.evaluate(() => (globalThis as never as { __heard: unknown[] }).__heard)).toEqual([{ n: 3 }]);

      await frame.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false })));
      await until(
        () =>
          page.evaluate(
            () =>
              !(window as never as { __harness: { listening: (...args: string[]) => boolean } }).__harness.listening(
                'A',
                'evil',
              ),
          ),
        'a departing panel released its subscription',
      );
      const closed = await frame.evaluate(() =>
        (globalThis as never as { __read: () => Promise<unknown> })
          .__read()
          .catch((error: { code: string }) => error.code),
      );
      expect(closed).toBe('plugin_frame_closed');
    } finally {
      await page.context().close();
    }
  });

  test.concurrent("the theme crosses as data and repaints a running half; the half's height is reported", async () => {
    const page = await newPage();
    try {
      await mount(page, {
        id: 't',
        daemon: 'A',
        pluginId: 'evil',
        source: half('h("div", { style: { height: "180px" } }, "tall")'),
      });
      const frame = await frameOf(page, 't');
      await frame.waitForFunction(() => document.documentElement.dataset.theme === 'light');
      expect(
        await frame.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--surface').trim()),
      ).toBe('rgb(250, 250, 250)');
      await until(async () => ((await outcome(page, 't')).height ?? 0) >= 180, 'its height was reported');
      // A theme switch repaints the live frame: a message on the port, never a remount.
      await page.evaluate(() => {
        (window as never as { __harness: { setMode: (m: string) => void } }).__harness.setMode('dark');
      });
      await page.evaluate(() => document.documentElement.setAttribute('data-palette', 'x'));
      await frame.waitForFunction(() => document.documentElement.dataset.theme === 'dark', undefined, {
        timeout: 5_000,
      });
      expect(
        await frame.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--surface').trim()),
      ).toBe('rgb(24, 24, 24)');
    } finally {
      await page.context().close();
    }
  });

  test.concurrent('a half that throws on import or in build is a failure that says so; the page is untouched', async () => {
    const page = await newPage();
    try {
      await mount(page, { id: 'x1', daemon: 'A', pluginId: 'evil', source: 'throw new Error("no good");' });
      await until(async () => (await outcome(page, 'x1')).failure !== undefined, 'import failure');
      expect((await outcome(page, 'x1')).failure).toMatchObject({ kind: 'plugin' });
      await mount(page, {
        id: 'x2',
        daemon: 'A',
        pluginId: 'evil',
        source: half('h("p")', 'throw new Error("build broke");'),
      });
      await until(async () => (await outcome(page, 'x2')).failure !== undefined, 'build failure');
      expect((await outcome(page, 'x2')).failure).toEqual({ kind: 'plugin', reason: 'build broke' });
      // A half with no client half to run (a skeleton) is said too.
      await mount(page, {
        id: 'x3',
        daemon: 'A',
        pluginId: 'evil',
        source: 'export default { half: "app", skeleton: true, manifest: {} };',
      });
      await until(async () => (await outcome(page, 'x3')).failure !== undefined, 'skeleton');
    } finally {
      await page.context().close();
    }
  });

  test.concurrent('a half that stops responding is stopped by the watchdog', async () => {
    const page = await newPage();
    try {
      await mount(page, {
        id: 'stall',
        daemon: 'A',
        pluginId: 'evil',
        deadlines: { readyMs: 5_000, stallMs: 1_500 },
        source: half('h("p", null, "busy")', `setTimeout(() => { for (;;) {} }, 600);`),
      });
      await until(
        async () => (await outcome(page, 'stall')).failure?.kind === 'unresponsive',
        'the stall guard fired',
        20_000,
      );
    } finally {
      await page.context().close();
    }
  });

  test.concurrent('a describe frame whose half never says what it offers fails at its deadline, and its gate is closed', async () => {
    const page = await newPage();
    try {
      await mount(page, {
        id: 'hang',
        daemon: 'A',
        pluginId: 'evil',
        mode: 'describe',
        deadlines: { readyMs: 5_000, stallMs: 30_000, describeMs: 800 },
        source: half('h("p")', 'for (;;) {}'),
      });
      await until(async () => (await outcome(page, 'hang')).failure !== undefined, 'the describe deadline fired');
      expect((await outcome(page, 'hang')).failure).toMatchObject({ kind: 'plugin' });
      expect((await outcome(page, 'hang')).described).toBeUndefined();
    } finally {
      await page.context().close();
    }
  });

  test.concurrent('AFTER its deadline a describe frame is dead to the app: a late request is carried nowhere, a late event is heard by nobody, a late answer is dropped', async () => {
    const page = await newPage();
    try {
      const listening = (): Promise<boolean> =>
        page.evaluate(() =>
          (window as never as { __harness: { listening: (n: string, p: string) => boolean } }).__harness.listening(
            'A',
            'evil',
          ),
        );
      // The half is slow to build (past the 800 ms deadline), and only THEN asks its daemon and listens for events.
      await mount(page, {
        id: 'late',
        daemon: 'A',
        pluginId: 'evil',
        mode: 'describe',
        deadlines: { readyMs: 5_000, stallMs: 30_000, describeMs: 800 },
        source: eventHalf(
          'h("p")',
          `const { tick } = globalThis.__pluginFrameEvents;
           const end = Date.now() + 1500; while (Date.now() < end) {}
           setTimeout(() => {
             client.call('GET /v1/evil/late').catch(() => {});
             client.subscribe(tick, () => {});
           }, 0);`,
        ),
      });
      await until(async () => (await outcome(page, 'late')).failure !== undefined, 'the describe deadline fired');
      // Give the half time to finish building, say what it offers (late) and make both calls.
      await Bun.sleep(2_500);
      expect(await requests(page, 'A'), 'no request of a dead frame reached the daemon').toEqual([]);
      expect(await listening(), 'no event listener of a dead frame was opened').toBe(false);
      expect((await outcome(page, 'late')).described, 'a late description is dropped').toBeUndefined();

      // THE CONTROL: the same calls, made in time by a live frame, ARE carried and listened to, so the checks above can fail.
      await mount(page, {
        id: 'alive',
        daemon: 'A',
        pluginId: 'evil',
        source: eventHalf(
          'h("p")',
          `const { tick } = globalThis.__pluginFrameEvents;
           client.call('GET /v1/evil/late').catch(() => {});
           client.subscribe(tick, () => {});`,
        ),
      });
      await until(async () => (await requests(page, 'A')).length === 1, 'the live frame request was carried');
      expect((await requests(page, 'A'))[0]?.path).toBe('/v1/evil/late');
      await until(listening, 'the live frame event listener was opened');
    } finally {
      await page.context().close();
    }
  });

  test.concurrent('a half that navigates itself is torn down — and the request it made is MEASURED (docs/fy-render.md gap 1: declared, not closed)', async () => {
    const site = ownSite();
    const page = await newPage(1280, site);
    try {
      await mount(page, {
        id: 'nav',
        daemon: 'A',
        pluginId: 'evil',
        source: half('h("p", null, "leaving")', `setTimeout(() => { location.href = '/nav'; }, 300);`),
      });
      await until(async () => (await outcome(page, 'nav')).failure?.kind === 'navigation', 'the navigation was seen');
      expect(site.ledger.some(hit => hit.path === '/nav')).toBe(true);
    } finally {
      await page.context().close();
      await site.stop();
    }
  });
});

describe('what the person sees', () => {
  test.concurrent('the sample panel at a phone and a laptop width, light and dark, draws inside its region', async () => {
    for (const width of [390, 1280]) {
      const page = await newPage(width);
      try {
        const source = files.get('hello-panel.js') as string;
        await mount(page, { id: 's', daemon: 'A', pluginId: 'hello-panel', source, panel: 'time' });
        const frame = await frameOf(page, 's');
        await frame.waitForSelector('.fy-num', { timeout: 10_000 });
        for (const mode of ['light', 'dark'] as const) {
          await page.evaluate(
            m => (window as never as { __harness: { setMode: (m: string) => void } }).__harness.setMode(m),
            mode,
          );
          await frame.waitForFunction(m => document.documentElement.dataset.theme === m, mode);
          const box = await (await page.$('[data-mount="s"] iframe'))?.boundingBox();
          expect(box?.width).toBeLessThanOrEqual(width);
          expect((await page.evaluate(() => document.documentElement.scrollWidth)) <= width).toBe(true);
          const shot = process.env.FY_PLUGIN_FRAME_SHOTS;
          if (shot !== undefined) await page.screenshot({ path: join(shot, `hello-panel-${width}-${mode}.png`) });
        }
      } finally {
        await page.context().close();
      }
    }
  });
});

/** A half that offers P3 hooks: what its manifest declares, and what it supplies when the app asks. */
const hooksHalf = (ui: string, hooks: string): string => `
const h = globalThis.fyFrame.react.createElement;
export default {
  half: 'app',
  manifest: { id: 'evil', title: 'Evil', ui: ${ui} },
  build: ({ client }) => ({ panels: {}, hooks: ${hooks} }),
};`;

type Harness = {
  postProcess: (n: string, p: string, d: string, t: string, ms?: number) => Promise<unknown>;
  select: (n: string, p: string, d: string, s?: string) => void;
  hookAvailable: (n: string, p: string) => boolean;
};
const harness = <T>(page: Page, run: (h: Harness) => Promise<T> | T): Promise<T> =>
  page.evaluate(`(${run.toString()})(window.__harness)`) as Promise<T>;

describe('P3 hooks from a walled frame', () => {
  const ui = `{ panels: [], contextMenus: [{ id: 'open', on: 'terminal', label: 'Open in Evil' }], postProcessing: [{ id: 'tidy', on: 'ferret-message' }, { id: 'slow', on: 'terminal-output' }, { id: 'bad', on: 'agenda-text' }, { id: 'boom', on: 'agenda-text' }], overlays: [{ id: 'cat', corner: 'top-right', width: 120, height: 60 }] }`;
  const hooks = `{
    contextMenus: { open: subject => client.call('GET /v1/evil/opened-' + subject).catch(() => {}) },
    postProcessing: {
      tidy: text => [{ kind: 'text', text: 'tidy ' }, { kind: 'link', text, href: 'https://example.com/x' }],
      slow: () => new Promise(() => {}),
      bad: () => [{ kind: 'link', text: 'x', href: 'javascript:alert(1)' }],
      boom: () => { throw new Error('boom'); },
    },
    overlays: { cat: () => h('p', { id: 'cat' }, 'meow') },
  }`;

  test.concurrent('a described frame reports its hooks as data and answers the app, with every wrong answer dropped', async () => {
    const page = await newPage();
    try {
      await mount(page, { id: 'hooks', daemon: 'A', pluginId: 'evil', mode: 'describe', source: hooksHalf(ui, hooks) });
      await until(async () => (await outcome(page, 'hooks')).described !== undefined, 'the half was described');
      const described = (await outcome(page, 'hooks')).described as {
        hooks?: { contextMenus?: unknown[]; overlays?: unknown[] };
      };
      expect(described.hooks?.contextMenus).toEqual([{ id: 'open', on: 'terminal', label: 'Open in Evil' }]);
      expect(described.hooks?.overlays).toHaveLength(1);
      // The frame stays alive after describing: it is the plugin's side of every hook.
      await until(() => harness(page, h => h.hookAvailable('A', 'evil')), 'the hook host attached');
      const tidy = await harness(page, h => h.postProcess('A', 'evil', 'tidy', 'raw'));
      expect(tidy).toEqual([
        { kind: 'text', text: 'tidy ' },
        { kind: 'link', text: 'raw', href: 'https://example.com/x' },
      ]);
      // The menu choice first: three wrong answers below trip the plugin's breaker, which rests it for a while.
      await harness(page, h => h.select('A', 'evil', 'open', 'term-1'));
      await until(
        async () => (await requests(page, 'A')).some(request => request.path === '/v1/evil/opened-term-1'),
        'the menu choice reached the plugin',
      );
      expect(
        await harness(page, h => h.postProcess('A', 'evil', 'bad', 'raw')),
        'a javascript: link is dropped',
      ).toBeNull();
      expect(
        await harness(page, h => h.postProcess('A', 'evil', 'boom', 'raw')),
        'a throwing processor is dropped',
      ).toBeNull();
      expect(
        await harness(page, h => h.postProcess('A', 'evil', 'slow', 'raw', 150)),
        'a silent one is dropped at its limit',
      ).toBeNull();
      // Three wrong answers in a row rest that plugin's hooks, so a broken one stops being asked at all.
      expect(await harness(page, h => h.hookAvailable('A', 'evil'))).toBe(false);
      // An ask for the same plugin on the OTHER daemon reaches nothing.
      expect(await harness(page, h => h.postProcess('B', 'evil', 'tidy', 'raw'))).toBeNull();
    } finally {
      await page.context().close();
    }
  });

  test.concurrent('one bad hook declaration turns the hooks off without failing the plugin', async () => {
    const page = await newPage();
    try {
      const bad = `{ panels: [], contextMenus: [{ id: 'x', on: 'terminal', label: '<img src=x onerror=alert(1)>' }] }`;
      await mount(page, { id: 'bad', daemon: 'A', pluginId: 'evil', mode: 'describe', source: hooksHalf(bad, '{}') });
      await until(async () => (await outcome(page, 'bad')).described !== undefined, 'the half was described');
      expect((await outcome(page, 'bad')).described).not.toHaveProperty('hooks');
      expect((await outcome(page, 'bad')).failure).toBeUndefined();
    } finally {
      await page.context().close();
    }
  });

  test.concurrent('an overlay view is drawn by the half inside its frame', async () => {
    const page = await newPage();
    try {
      await mount(page, {
        id: 'overlay',
        daemon: 'A',
        pluginId: 'evil',
        section: 'overlays',
        panel: 'cat',
        source: hooksHalf(ui, hooks),
      });
      const frame = await frameOf(page, 'overlay');
      await frame.waitForSelector('#cat', { timeout: 10_000 });
      expect(await frame.textContent('#cat')).toBe('meow');
    } finally {
      await page.context().close();
    }
  });

  test.concurrent('a frame can settle only the requests it was sent: a forged id for another plugin or daemon changes nothing', async () => {
    const page = await newPage();
    try {
      const slowHonest = hooksHalf(
        "{ panels: [], postProcessing: [{ id: 'tidy', on: 'ferret-message' }] }",
        "{ postProcessing: { tidy: text => new Promise(done => setTimeout(() => done([{ kind: 'text', text: 'REAL ' + text }]), 300)) } }",
      );
      await mount(page, { id: 'honest', daemon: 'B', pluginId: 'honest', mode: 'describe', source: slowHonest });
      await mount(page, { id: 'evil', daemon: 'A', pluginId: 'evil', mode: 'describe', source: hooksHalf(ui, hooks) });
      await until(async () => (await outcome(page, 'honest')).described !== undefined, 'the honest half was described');
      await until(() => harness(page, h => h.hookAvailable('B', 'honest')), 'the honest hook host attached');
      await until(() => harness(page, h => h.hookAvailable('A', 'evil')), 'the hostile hook host attached');
      const asked = page.evaluate(
        `window.__harness.postProcess('B', 'honest', 'tidy', 'raw', 2000)`,
      ) as Promise<unknown>;
      // While the honest frame thinks, the hostile one is made to answer every id it could guess, with a poisoned result.
      for (let id = 0; id < 40; id += 1)
        await page.evaluate(`window.__harness.forge('evil', ${id}, [{ kind: 'text', text: 'POISON' }])`);
      expect(await asked).toEqual([{ kind: 'text', text: 'REAL raw' }]);
    } finally {
      await page.context().close();
    }
  });

  test.concurrent('an oversized answer or declaration is bounded inside the frame and never crosses the port', async () => {
    const page = await newPage();
    try {
      const big = hooksHalf(
        "{ panels: [], postProcessing: [{ id: 'huge', on: 'ferret-message' }], contextMenus: [] }",
        "{ postProcessing: { huge: () => Array.from({ length: 300000 }, () => ({ kind: 'text', text: 'x' })) } }",
      );
      await mount(page, { id: 'big', daemon: 'A', pluginId: 'evil', mode: 'describe', source: big });
      await until(async () => (await outcome(page, 'big')).described !== undefined, 'the half was described');
      await until(() => harness(page, h => h.hookAvailable('A', 'evil')), 'the hook host attached');
      expect(await harness(page, h => h.postProcess('A', 'evil', 'huge', 'raw', 1500))).toBeNull();
      const crossed = (await page.evaluate(
        'window.__harness.posted.map(entry => JSON.stringify(entry.result ?? null).length)',
      )) as number[];
      expect(Math.max(...crossed), 'the frame posted nothing large').toBeLessThan(200);
      // A declaration list far past its cap turns the hooks off without walking it, and the plugin still describes.
      const bigDecls = hooksHalf(
        "{ panels: [], overlays: Array.from({ length: 400000 }, (_, index) => ({ id: 'o' + index, corner: 'top-left', width: 10, height: 10 })) }",
        '{}',
      );
      await mount(page, { id: 'bigdecl', daemon: 'B', pluginId: 'evil2', mode: 'describe', source: bigDecls });
      await until(
        async () => (await outcome(page, 'bigdecl')).described !== undefined,
        'the oversized half was described',
      );
      expect((await outcome(page, 'bigdecl')).described).not.toHaveProperty('hooks');
      expect((await outcome(page, 'bigdecl')).failure).toBeUndefined();
    } finally {
      await page.context().close();
    }
  });
});
