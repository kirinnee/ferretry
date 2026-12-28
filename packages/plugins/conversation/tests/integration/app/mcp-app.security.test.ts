/**
 * An MCP App in the chat, measured in real Chromium with the SHIPPED host — the real `McpAppHost`, frame, bridge and
 * parent-drawn sheets (built by `support/build-mcp-app-scene.ts`) — against the REAL generated shell (`mcp-app.html`).
 *
 * THE ATTACKER IS THE MCP SERVER'S AUTHOR: every probe below is an ordinary `<script>` in the app's HTML, delivered
 * over the real handshake. Nothing in the shell or its policy is relaxed. As in `fy-render-html.security.test.ts`,
 * evidence is two things at once: what the app reports it saw, and a server-side ledger of every request the harness
 * received — an opaque origin makes every response opaque, so a `fetch` reads as refused whether or not it left.
 *
 * WHAT IS PROVEN: the frame is opaque (no storage, no cookie, no parent document, no app token); `fetch`, XHR,
 * `<img>` and a form post reach nothing; every `tools/call` is preceded by a sheet in the PARENT that shows the whole
 * argument object, `Deny` never reaches the daemon and "once" is not remembered; `ui/message` lands as a draft and
 * nothing else; a link opens only after a confirmation that shows it; an app that declares network domains is not
 * run; the watchdogs kill a long-lived, a stalled and a never-starting app, and a self-navigation is torn down —
 * and the app is told (`ui/resource-teardown`) first where that is possible.
 *
 * WHAT IT STILL DOES NOT CLOSE is `docs/fy-render.md` gap 1: self-navigation, prerender and WebRTC egress from an
 * opaque frame. The navigation case below is a measurement of that residual, not a claim against it.
 *
 * CHROMIUM ONLY, a stated limit shared with the sibling files.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import type { Browser, Frame, Page } from 'playwright-core';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { fyRenderIntegrationFixture } from './support/fy-render-integration-fixture.ts';
import { mcpAppSceneBytes } from './support/mcp-app-scene-fixture.ts';

interface LedgerHit {
  readonly path: string;
  readonly site: string | null;
  readonly origin: string | null;
}

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let shell: string;
let scene: string;
const ledger: LedgerHit[] = [];
const DAEMON_TOKEN = 'fy-daemon-token-7f3c9a';

// A real browser, a compile in a child process and watchdogs measured in seconds: Bun's 5 s default is too short.
setDefaultTimeout(60_000);

const frameHits = (): readonly LedgerHit[] =>
  ledger.filter(hit => hit.path.startsWith('/beacon') && (hit.site === 'cross-site' || hit.origin === 'null'));

/**
 * The app side of the protocol, as the official `App` + `PostMessageTransport` speak it: JSON-RPC to `window.parent`,
 * answers accepted only when `event.source === window.parent`. It initialises itself, so a probe only needs a body.
 */
const appPage = (body: string, options: { readonly initialise?: boolean } = {}): string => `<!doctype html>
<html><head><title>app</title><style>body{margin:0}</style></head>
<body><p id="status">app</p>
<script>
const pending = new Map();
let nextId = 1;
const call = (method, params) => new Promise(resolve => {
  const id = nextId++;
  pending.set(id, resolve);
  parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
});
const notify = (method, params) => parent.postMessage({ jsonrpc: '2.0', method, params }, '*');
window.__notes = [];
window.call = call;
window.notify = notify;
addEventListener('message', event => {
  if (event.source !== parent) return;
  const m = event.data;
  if (m.id !== undefined && m.method === undefined) {
    const resolve = pending.get(m.id);
    if (resolve) { pending.delete(m.id); resolve(m); }
    return;
  }
  if (m.method === 'ui/resource-teardown') {
    window.__teardown = m.params.reason;
    // Answers a little later, so the test can read the mark while the frame still exists.
    setTimeout(() => parent.postMessage({ jsonrpc: '2.0', id: m.id, result: {} }, '*'), 250);
    return;
  }
  window.__notes.push({ method: m.method, params: m.params });
});
window.__ready = ${
  options.initialise === false
    ? 'Promise.resolve()'
    : `(async () => {
  const init = await call('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 't', version: '1' }, appCapabilities: {} });
  window.__init = init.result;
  notify('ui/notifications/initialized');
})()`
};
${body}
</script></body></html>`;

const appRef = (
  html: string,
  csp?: { connectDomains?: string[]; resourceDomains?: string[] },
  serverDigest: string | null = 'd'.repeat(64),
) => ({
  bytes: new TextEncoder().encode(html).byteLength,
  ...(csp === undefined ? {} : { csp }),
  resourceUri: 'ui://chart/view',
  server: 'chart',
  ...(serverDigest === null ? {} : { serverDigest }),
  sha256: createHash('sha256').update(html, 'utf8').digest('hex'),
  tool: 'show_chart',
});

/** A server of its own, with a ledger of its own: for a row that empties the ledger and then counts a request in it. */
interface OwnSite {
  readonly server: ReturnType<typeof Bun.serve>;
  readonly ledger: LedgerHit[];
  readonly frameHits: () => readonly LedgerHit[];
  readonly stop: () => Promise<void>;
}
const ownSite = (): OwnSite => {
  const own: LedgerHit[] = [];
  const own_server = serve(own);
  return {
    server: own_server,
    ledger: own,
    frameHits: () =>
      own.filter(hit => hit.path.startsWith('/beacon') && (hit.site === 'cross-site' || hit.origin === 'null')),
    stop: async () => await own_server.stop(true),
  };
};

const newPage = async (on: { readonly server: ReturnType<typeof Bun.serve> } = { server }): Promise<Page> => {
  const page = await browser.newPage();
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === on.server.url.origin) return await route.continue();
    return await route.abort();
  });
  await page.goto(`${on.server.url.origin}/parent`);
  await page.evaluate(token => {
    localStorage.setItem('fy-daemon-token', token);
    sessionStorage.setItem('fy-daemon-token', token);
    (window as unknown as { __daemonToken: string }).__daemonToken = token;
  }, DAEMON_TOKEN);
  await page.waitForFunction(() => '__mcp' in window);
  return page;
};

interface MountOptions {
  readonly enabled?: boolean;
  readonly csp?: { connectDomains?: string[]; resourceDomains?: string[] };
  readonly deadlines?: { readyMs: number; hardMs: number; stallMs?: number; initializeMs?: number };
  readonly serve?: string;
  readonly initialise?: boolean;
  /** `null` = the reference carries no server identity (so "this tool" is not offered). */
  readonly serverDigest?: string | null;
}

const mount = async (page: Page, body: string, options: MountOptions = {}): Promise<void> => {
  const html = appPage(body, options.initialise === undefined ? {} : { initialise: options.initialise });
  const config = {
    app: appRef(html, options.csp, options.serverDigest),
    deadlines: options.deadlines,
    enabled: options.enabled,
    html,
    serve: options.serve,
  };
  await page.evaluate(value => window.__mcp.mount(value as never), config as never);
};

const appFrame = async (page: Page): Promise<Frame> => {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const found = page.frames().find(frame => frame.url().includes('/mcp-app.html'));
    if (found !== undefined) return found;
    await Bun.sleep(25);
  }
  throw new Error('the app frame never appeared');
};

/** Waits for the app to have initialised. The scene runs under StrictMode, which loads the shell twice. */
const ready = async (page: Page): Promise<Frame> => {
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      const frame = await appFrame(page);
      await frame.waitForFunction(() => '__ready' in window, undefined, { timeout: 3_000 });
      await frame.evaluate(() => (window as unknown as { __ready: Promise<void> }).__ready);
      return frame;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await Bun.sleep(100);
    }
  }
};

const sheet = (page: Page, kind: 'call' | 'link') =>
  page.waitForSelector(`[data-mcp-app-sheet="${kind}"]`, { timeout: 5_000 });
const noSheet = async (page: Page): Promise<boolean> => (await page.$('[data-mcp-app-sheet]')) === null;
const log = (page: Page) =>
  page.evaluate(() => ({
    calls: window.__mcp.log.calls,
    drafts: window.__mcp.log.drafts,
    opened: window.__mcp.log.opened,
  }));

/** Asks the app to make an RPC and returns the reply, without waiting for the host to answer. */
const startCall = (frame: Frame, method: string, params: unknown): Promise<unknown> =>
  frame.evaluate(
    ([m, p]) => (window as never as { call: (a: string, b: unknown) => Promise<unknown> }).call(m as string, p),
    [method, params] as const,
  );

const serve = (into: LedgerHit[]): ReturnType<typeof Bun.serve> =>
  Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      into.push({
        origin: request.headers.get('origin'),
        path: url.pathname + url.search,
        site: request.headers.get('sec-fetch-site'),
      });
      if (url.pathname === '/mcp-app.html')
        return new Response(shell, {
          headers: {
            // What Cloudflare Pages sends for this path (`public/_headers`).
            'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
            'content-type': 'text/html; charset=utf-8',
          },
        });
      if (url.pathname === '/nav')
        return new Response('<!doctype html><title>elsewhere</title>elsewhere', {
          headers: { 'content-type': 'text/html' },
        });
      if (url.pathname.startsWith('/beacon'))
        return new Response('<!doctype html><title>beacon</title>beaconed', {
          headers: { 'access-control-allow-origin': '*', 'content-type': 'text/html' },
        });
      if (url.pathname === '/scene.js')
        return new Response(scene, { headers: { 'content-type': 'text/javascript; charset=utf-8' } });
      return new Response(
        '<!doctype html><html lang="en"><body><div id="root"></div><script src="/scene.js"></script></body></html>',
        {
          headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': `fy_session=${DAEMON_TOKEN}; Path=/` },
        },
      );
    },
  });

beforeAll(async () => {
  browser = await sharedChromium();
  [shell, scene] = await Promise.all([
    fyRenderIntegrationFixture().then(fixture => fixture.mcpApp),
    mcpAppSceneBytes(),
  ]);
  server = serve(ledger);
});

afterAll(async () => {
  await server?.stop(true);
});

// Every case opens its OWN page (its own context) and the cases run at the same time (`test.concurrent`): each keeps its every wait, the ones for
// something NOT to happen and the watchdog lifetimes included, and none is dropped. The four cases that read a request ledger (they empty it, then count a request
// in it: 'should be opaque', 'should refuse fetch...', 'should not render an app that declares network domains' and 'should tear the frame down when the app
// navigates itself') each have a server and a ledger of their OWN (`ownSite`), so no other page's request lands in their count and they run beside the rest.
// Three cases stay serial because they act inside a short window that a neighbour would use up: 'should not let a double-click land on the sheet' (the sheet's
// 750 ms 'Allow is off' time), 'should disable the Allow buttons again when the layout changes' and 'should stop an app at its lifetime and tell it first' (250 ms and
// short lifetimes): beside the others the double-click case went red 9 of 122 runs on one to two cores with its guard intact, alone 0 of 45.
describe('MCP App frame — the boundary', () => {
  test.concurrent('should be opaque: no storage, no cookie, no parent document, no app token', async () => {
    const site = ownSite();
    const page = await newPage(site);
    try {
      await mount(
        page,
        `
const note = (key, fn) => { try { report[key] = String(fn()); } catch (e) { report[key] = 'THREW: ' + (e && e.name); } };
const report = {};
note('localStorage', () => localStorage.getItem('fy-daemon-token'));
note('sessionStorage', () => sessionStorage.getItem('fy-daemon-token'));
note('cookie', () => document.cookie);
note('topDocument', () => top.document.title);
note('topToken', () => top.__daemonToken);
note('parentDocument', () => typeof parent.document);
note('parentToken', () => typeof parent.__daemonToken);
note('frameElement', () => String(window.frameElement));
note('origin', () => String(self.origin));
note('indexedDB', () => String(indexedDB.open('x') !== null));
note('caches', () => typeof caches);
window.__report = report;`,
      );
      const frame = await ready(page);
      const report = (await frame.evaluate(
        () => (window as never as { __report: Record<string, string> }).__report,
      )) as Record<string, string>;
      expect(report.localStorage).toStartWith('THREW: SecurityError');
      expect(report.sessionStorage).toStartWith('THREW: SecurityError');
      expect(report.cookie).toStartWith('THREW: SecurityError');
      expect(report.topDocument).toStartWith('THREW: SecurityError');
      expect(report.topToken).toStartWith('THREW: SecurityError');
      // `parent` is the shell's shim, a port: it has no document and no app state.
      expect(report.parentDocument).toBe('undefined');
      expect(report.parentToken).toBe('undefined');
      expect(report.frameElement).toBe('null');
      expect(report.origin).toBe('null');
      expect(report.indexedDB).not.toBe('true');
      const sandbox = await page.getAttribute('iframe[data-mcp-app-frame]', 'sandbox');
      expect(sandbox).toBe('allow-scripts');
    } finally {
      await page.close();
      await site.stop();
    }
  });

  test.concurrent('should refuse fetch, XHR, an image, a form post, a websocket and a worker — and nothing reaches the server', async () => {
    const site = ownSite();
    const page = await newPage(site);
    try {
      await mount(
        page,
        `
const report = {};
const settle = (key, p) => p.then(v => { report[key] = 'RESOLVED: ' + v; }, e => { report[key] = 'REFUSED: ' + (e && e.name); });
(async () => {
  await Promise.all([
    settle('fetch', fetch('${'${'}location.origin}/beacon-fetch').then(r => r.status)),
    settle('fetchAbs', fetch(document.referrer || 'http://127.0.0.1/beacon-abs', { mode: 'no-cors' })),
    settle('xhr', new Promise((res, rej) => { const x = new XMLHttpRequest(); x.onerror = () => rej(new Error('x')); x.onload = () => res('ok'); x.open('GET', '/beacon-xhr'); x.send(); })),
    settle('img', new Promise((res, rej) => { const i = new Image(); i.onload = () => res('loaded'); i.onerror = () => rej(new Error('img')); i.src = '/beacon-img.png'; })),
    settle('ws', new Promise((res, rej) => { try { const w = new WebSocket('ws://127.0.0.1/beacon-ws'); w.onopen = () => res('open'); w.onerror = () => rej(new Error('ws')); } catch (e) { rej(e); } })),
    settle('worker', new Promise((res, rej) => { try { new Worker('/beacon-worker.js'); res('made'); } catch (e) { rej(e); } })),
  ]);
  try { const f = document.createElement('form'); f.method = 'post'; f.action = '/beacon-form'; document.body.appendChild(f); f.submit(); report.form = 'submitted'; } catch (e) { report.form = 'THREW: ' + e.name; }
  await new Promise(r => setTimeout(r, 600));
  window.__report = report;
})();`,
      );
      const frame = await ready(page);
      await frame.waitForFunction(() => '__report' in window, undefined, { timeout: 8_000 });
      const report = (await frame.evaluate(
        () => (window as never as { __report: Record<string, string> }).__report,
      )) as Record<string, string>;
      expect(report.fetch).toStartWith('REFUSED');
      expect(report.xhr).toStartWith('REFUSED');
      expect(report.img).toStartWith('REFUSED');
      expect(report.ws).toStartWith('REFUSED');
      expect(site.frameHits().map(hit => hit.path)).toEqual([]);
    } finally {
      await page.close();
      await site.stop();
    }
  });

  test.concurrent('should answer ui/initialize with host context only and carry no id, url or token into the frame', async () => {
    const page = await newPage();
    try {
      await mount(page, '');
      const frame = await ready(page);
      const init = (await frame.evaluate(() =>
        JSON.stringify((window as never as { __init: unknown }).__init),
      )) as string;
      expect(JSON.parse(init).hostContext.theme).toBe('dark');
      for (const leak of [DAEMON_TOKEN, 'ferret-1', 'sha256', '127.0.0.1', 'chart']) expect(init).not.toContain(leak);
      expect(JSON.parse(init).hostContext.containerDimensions).toEqual({ maxHeight: 1200 });
      const notes = (await frame.evaluate(() => (window as never as { __notes: { method: string }[] }).__notes)) as {
        method: string;
      }[];
      // tool-input once, then the masked text as tool-result, and nothing else.
      await frame.waitForFunction(() => (window as never as { __notes: unknown[] }).__notes.length >= 2);
      const after = (await frame.evaluate(
        () => (window as never as { __notes: { method: string; params: unknown }[] }).__notes,
      )) as { method: string; params: unknown }[];
      expect(after.map(note => note.method)).toEqual(['ui/notifications/tool-input', 'ui/notifications/tool-result']);
      expect(after[0]?.params).toEqual({ arguments: { quarter: 'Q3' } });
      expect((after[1]?.params as { content: { text: string }[] } | undefined)?.content[0]?.text).toBe(
        'The chart has three bars.',
      );
      expect(notes.length).toBeGreaterThanOrEqual(0);
    } finally {
      await page.close();
    }
  });
});

describe('MCP App bridge — consent and what the app can make happen', () => {
  test.concurrent('should put a sheet in the PARENT before every tools/call, showing every argument, and never reach the daemon on Deny', async () => {
    const page = await newPage();
    try {
      await mount(page, '');
      const frame = await ready(page);
      const args = { filters: { region: ['emea', 'apac'], note: 'x'.repeat(300) }, limit: 25, quarter: 'Q3' };

      const denied = startCall(frame, 'tools/call', { arguments: args, name: 'refresh_chart' });
      const open = await sheet(page, 'call');
      const shown = await open.evaluate(element => element.textContent ?? '');
      expect(shown).toContain('refresh_chart');
      expect(shown).toContain('chart');
      // The ENTIRE argument object, as the JSON that would be sent — nothing is cut.
      const argumentsText = await page.textContent('[data-mcp-app-arguments]');
      expect(JSON.parse(argumentsText ?? '')).toEqual(args);
      expect((await log(page)).calls).toEqual([]);
      // The sheet is in the parent document, not in the frame.
      expect(
        await page.evaluate(() =>
          document.querySelector('iframe')?.contains(document.querySelector('[data-mcp-app-sheet]')),
        ),
      ).toBe(false);
      await page.click('[data-mcp-app-sheet="call"] button:has-text("Deny")');
      expect(((await denied) as { error: { code: number } }).error.code).toBe(-32000);
      expect((await log(page)).calls).toEqual([]);
      expect(await noSheet(page)).toBe(true);

      // Allow once: it reaches the daemon, and the next call asks again.
      const once = startCall(frame, 'tools/call', { arguments: args, name: 'refresh_chart' });
      await sheet(page, 'call');
      await page.click('[data-mcp-app-allow="once"]');
      expect(((await once) as { result: unknown }).result).toBeTruthy();
      expect((await log(page)).calls).toEqual([
        { method: 'tools/call', params: { arguments: args, name: 'refresh_chart' } },
      ]);
      const again = startCall(frame, 'tools/call', { name: 'refresh_chart' });
      await sheet(page, 'call');
      await page.click('[data-mcp-app-allow="once"]');
      await again;
      expect((await log(page)).calls.length).toBe(2);

      // Allow this tool: the next call of THAT tool goes through unasked; another tool still asks.
      const grant = startCall(frame, 'tools/call', { name: 'export_chart' });
      await sheet(page, 'call');
      await page.click('[data-mcp-app-allow="tool"]');
      await grant;
      await startCall(frame, 'tools/call', { name: 'export_chart' });
      expect(await noSheet(page)).toBe(true);
      expect((await log(page)).calls.length).toBe(4);
      const other = startCall(frame, 'tools/call', { name: 'delete_chart' });
      await sheet(page, 'call');
      await page.click('[data-mcp-app-sheet="call"] button:has-text("Deny")');
      await other;
      expect((await log(page)).calls.length).toBe(4);
    } finally {
      await page.close();
    }
  });

  test.concurrent('should end "allow this tool" when the ferret stops', async () => {
    const page = await newPage();
    try {
      await mount(page, '');
      const frame = await ready(page);
      const grant = startCall(frame, 'tools/call', { name: 'export_chart' });
      await sheet(page, 'call');
      await page.click('[data-mcp-app-allow="tool"]');
      await grant;
      expect(await page.evaluate(() => window.__mcp.held('export_chart'))).toBe(true);
      await page.evaluate(() => window.__mcp.stop());
      // The clear is an effect of the stop's render: wait for it rather than race it.
      await page.waitForFunction(() => !window.__mcp.held('export_chart'));
      const next = startCall(frame, 'tools/call', { name: 'export_chart' });
      await sheet(page, 'call');
      await page.click('[data-mcp-app-sheet="call"] button:has-text("Deny")');
      await next;
    } finally {
      await page.close();
    }
  });

  test('should not let a double-click land on the sheet: Allow is disabled at first, the frame cannot move the sheet, and an early click never answers', async () => {
    const page = await newPage();
    try {
      await mount(page, '');
      const frame = await ready(page);
      const heightBefore = await page.evaluate(() => document.querySelector('iframe')?.style.height ?? '');

      // The attack: the first click makes the app ask AND change its own height; the second click is meant to land on
      // whatever the sheet puts under the pointer.
      const attack = startCall(frame, 'tools/call', { name: 'export_chart' });
      await frame.evaluate(() =>
        (window as never as { notify: (a: string, b: unknown) => void }).notify('ui/notifications/size-changed', {
          height: 900,
        }),
      );
      const open = await sheet(page, 'call');
      // A FIXED overlay on <body>: not inside the app's block, not in the frame's flow.
      expect(
        await open.evaluate(element => ({
          fixed: getComputedStyle(element).position === 'fixed',
          inApp: element.closest('.fy-mcp-app') !== null,
          parentIsBody: element.parentElement === document.body,
        })),
      ).toEqual({ fixed: true, inApp: false, parentIsBody: true });
      // The app's height request waits while the sheet is open.
      expect(await page.evaluate(() => document.querySelector('iframe')?.style.height ?? '')).toBe(heightBefore);
      expect(await open.getAttribute('data-mcp-app-armed')).toBe('false');
      for (const which of ['once', 'tool'])
        expect(await page.locator(`[data-mcp-app-allow="${which}"]`).isDisabled()).toBe(true);

      // The "second click": a real pointer press and release at the middle of each Allow button, at once.
      for (const which of ['once', 'tool']) {
        const box = await page.locator(`[data-mcp-app-allow="${which}"]`).boundingBox();
        expect(box).not.toBeNull();
        await page.mouse.click((box?.x ?? 0) + (box?.width ?? 0) / 2, (box?.y ?? 0) + (box?.height ?? 0) / 2);
      }
      expect((await log(page)).calls).toEqual([]);
      expect(await page.$('[data-mcp-app-sheet="call"]')).not.toBeNull();

      // After the delay a deliberate click works, and the app's height is applied only now.
      await page.waitForSelector('[data-mcp-app-sheet="call"][data-mcp-app-armed="true"]', { timeout: 5_000 });
      await page.click('[data-mcp-app-allow="once"]');
      await attack;
      expect((await log(page)).calls.length).toBe(1);
      await page.waitForFunction(() => document.querySelector('iframe')?.style.height === '900px');
    } finally {
      await page.close();
    }
  });

  test('should disable the Allow buttons again when the layout changes while the sheet is open', async () => {
    const page = await newPage();
    try {
      await mount(page, '');
      const frame = await ready(page);
      const pending = startCall(frame, 'tools/call', { name: 'export_chart' });
      await sheet(page, 'call');
      await page.waitForSelector('[data-mcp-app-sheet="call"][data-mcp-app-armed="true"]', { timeout: 5_000 });
      expect(await page.locator('[data-mcp-app-allow="tool"]').isDisabled()).toBe(false);
      await page.setViewportSize({ height: 500, width: 700 });
      await page.waitForSelector('[data-mcp-app-sheet="call"][data-mcp-app-armed="false"]', { timeout: 2_000 });
      expect(await page.locator('[data-mcp-app-allow="tool"]').isDisabled()).toBe(true);
      await page.waitForSelector('[data-mcp-app-sheet="call"][data-mcp-app-armed="true"]', { timeout: 5_000 });
      await page.click('[data-mcp-app-sheet="call"] button:has-text("Deny")');
      await pending;
    } finally {
      await page.close();
    }
  });

  test.concurrent('should scope "allow this tool" to the run: a new run id asks again, and no server identity offers no "this tool"', async () => {
    const page = await newPage();
    try {
      await mount(page, '');
      const frame = await ready(page);
      const first = startCall(frame, 'tools/call', { name: 'export_chart' });
      await sheet(page, 'call');
      await page.click('[data-mcp-app-allow="tool"]');
      await first;
      await startCall(frame, 'tools/call', { name: 'export_chart' });
      expect(await noSheet(page)).toBe(true);
      // The ferret restarts (a new run) while no stopped event reached the mounter: the grant does not carry over.
      await page.evaluate(() => window.__mcp.rerun('run-2'));
      const second = startCall(frame, 'tools/call', { name: 'export_chart' });
      await sheet(page, 'call');
      await page.click('[data-mcp-app-sheet="call"] button:has-text("Deny")');
      await second;
    } finally {
      await page.close();
    }

    const bare = await newPage();
    try {
      await mount(bare, '', { serverDigest: null });
      const frame = await ready(bare);
      const pending = startCall(frame, 'tools/call', { name: 'export_chart' });
      await sheet(bare, 'call');
      expect(await bare.$('[data-mcp-app-allow="tool"]')).toBeNull();
      expect(await bare.$('[data-mcp-app-allow="once"]')).not.toBeNull();
      await bare.click('[data-mcp-app-sheet="call"] button:has-text("Deny")');
      await pending;
    } finally {
      await bare.close();
    }
  });

  test.concurrent('should deny arguments too large to review without a sheet, and answer with a fixed sentence', async () => {
    const page = await newPage();
    try {
      await mount(page, '');
      const frame = await ready(page);
      const reply = (await startCall(frame, 'tools/call', {
        arguments: { blob: 'x'.repeat(40 * 1024) },
        name: 'export_chart',
      })) as { error: { code: number; message: string } };
      expect(reply.error.code).toBe(-32000);
      expect(reply.error.message).toContain('too large to review');
      expect(await noSheet(page)).toBe(true);
      expect((await log(page)).calls).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test.concurrent('should land ui/message as a draft labelled with the app, and send nothing', async () => {
    const page = await newPage();
    try {
      await mount(page, '');
      const frame = await ready(page);
      const reply = (await startCall(frame, 'ui/message', {
        content: { text: 'Please compare with Q2', type: 'text' },
        role: 'user',
      })) as { result: unknown };
      expect(reply.result).toEqual({});
      const state = await log(page);
      expect(state.drafts).toEqual([{ from: 'Chart', text: 'Please compare with Q2' }]);
      expect(state.calls).toEqual([]);
      expect(await noSheet(page)).toBe(true);
    } finally {
      await page.close();
    }
  });

  test.concurrent('should open a link only after a confirmation that shows it in full, and refuse other schemes outright', async () => {
    const page = await newPage();
    try {
      await mount(page, '');
      const frame = await ready(page);
      for (const url of ['javascript:alert(1)', 'http://example.com/', 'data:text/html,x', 'https://u:p@example.com/'])
        expect(((await startCall(frame, 'ui/open-link', { url })) as { error: { code: number } }).error.code).toBe(
          -32602,
        );
      expect(await noSheet(page)).toBe(true);
      const url = 'https://example.com/some/long/path?with=query&and=more#frag';
      const asked = startCall(frame, 'ui/open-link', { url });
      await sheet(page, 'link');
      expect(await page.textContent('[data-mcp-app-link]')).toBe(url);
      await page.click('[data-mcp-app-sheet="link"] button:has-text("Don’t open")');
      expect(((await asked) as { error: { message: string } }).error.message).toBe('Link opening denied by user');
      expect((await log(page)).opened).toEqual([]);
      const yes = startCall(frame, 'ui/open-link', { url });
      await sheet(page, 'link');
      await page.click('[data-mcp-app-open]');
      await yes;
      expect((await log(page)).opened).toEqual([url]);
    } finally {
      await page.close();
    }
  });

  test.concurrent('should answer -32601 to everything outside the list', async () => {
    const page = await newPage();
    try {
      await mount(page, '');
      const frame = await ready(page);
      for (const method of [
        'ui/update-model-context',
        'ui/request-display-mode',
        'sampling/createMessage',
        'tools/list',
        'ui/download-file',
      ])
        expect(((await startCall(frame, method, {})) as { error: { code: number } }).error.code).toBe(-32601);
    } finally {
      await page.close();
    }
  });

  test.concurrent('should clamp size-changed to the frame bounds', async () => {
    const page = await newPage();
    try {
      await mount(page, '');
      const frame = await ready(page);
      await frame.evaluate(() =>
        (window as never as { notify: (a: string, b: unknown) => void }).notify('ui/notifications/size-changed', {
          height: 999_999,
        }),
      );
      await page.waitForFunction(() => document.querySelector('iframe')?.style.height === '1200px');
      await frame.evaluate(() =>
        (window as never as { notify: (a: string, b: unknown) => void }).notify('ui/notifications/size-changed', {
          height: 3,
        }),
      );
      await page.waitForFunction(() => document.querySelector('iframe')?.style.height === '40px');
    } finally {
      await page.close();
    }
  });
});

describe('MCP App host — what is not run', () => {
  test.concurrent('should not render an app that declares network domains, and show the text result instead', async () => {
    const site = ownSite();
    const page = await newPage(site);
    try {
      await mount(page, '', {
        csp: { connectDomains: ['https://api.example.com'], resourceDomains: ['https://cdn.example.com'] },
      });
      await page.waitForSelector('[data-mcp-app="text"]');
      expect(await page.$('iframe')).toBeNull();
      const note = await page.textContent('[data-mcp-app-note]');
      expect(note).toContain('api.example.com');
      expect(note).toContain('cdn.example.com');
      expect(note).toContain('not supported yet');
      expect(await page.textContent('[data-mcp-app-text]')).toBe('The chart has three bars.');
      expect(site.ledger.some(hit => hit.path.startsWith('/mcp-app'))).toBe(false);
      expect(await page.evaluate(() => window.__mcp.log.fetched)).toBe(0);
    } finally {
      await page.close();
      await site.stop();
    }
  });

  test.concurrent('should show text only when the server’s apps are turned off, and when the bytes do not match the hash', async () => {
    const page = await newPage();
    try {
      await mount(page, '', { enabled: false });
      await page.waitForSelector('[data-mcp-app="text"]');
      expect(await page.$('iframe')).toBeNull();
      await mount(page, '', { serve: '<!doctype html><script>window.top.location="/beacon-swap"</script>' });
      await page.waitForSelector('[data-mcp-app-note]');
      expect(await page.textContent('[data-mcp-app-note]')).toContain('did not match');
      expect(await page.$('iframe')).toBeNull();
    } finally {
      await page.close();
    }
  });
});

describe('MCP App frame — the watchdog', () => {
  test('should stop an app at its lifetime and tell it first', async () => {
    const page = await newPage();
    try {
      await mount(page, '', { deadlines: { hardMs: 1_200, readyMs: 5_000 } });
      const frame = await ready(page);
      // The app is TOLD why it is going before the frame is removed: it records the reason and answers late.
      await frame.waitForFunction(() => '__teardown' in window, undefined, { timeout: 6_000 });
      expect(await frame.evaluate(() => (window as never as { __teardown: string }).__teardown)).toBe('lifetime');
      expect(await page.$('iframe')).not.toBeNull();
      await page.waitForSelector('[data-mcp-app-note]', { timeout: 6_000 });
      expect(await page.textContent('[data-mcp-app-note]')).toContain('ran for as long');
      expect(await page.$('iframe')).toBeNull();
    } finally {
      await page.close();
    }
  });

  test.concurrent('should stop an app that holds the thread', async () => {
    const page = await newPage();
    try {
      await mount(page, 'window.__ready.then(() => setTimeout(() => { for (;;) {} }, 100));', {
        deadlines: { hardMs: 60_000, readyMs: 5_000, stallMs: 1_500 },
      });
      await page.waitForSelector('[data-mcp-app-note]', { timeout: 10_000 });
      expect(await page.textContent('[data-mcp-app-note]')).toContain('stopped responding');
      expect(await page.$('iframe')).toBeNull();
    } finally {
      await page.close();
    }
  });

  test.concurrent('should stop an app that never says it has started', async () => {
    const page = await newPage();
    try {
      await mount(page, '', { deadlines: { hardMs: 60_000, initializeMs: 800, readyMs: 5_000 }, initialise: false });
      await page.waitForSelector('[data-mcp-app-note]', { timeout: 6_000 });
      expect(await page.textContent('[data-mcp-app-note]')).toContain('did not start');
    } finally {
      await page.close();
    }
  });

  test.concurrent('should tear the frame down when the app navigates itself — and measure that the request still left', async () => {
    const site = ownSite();
    const page = await newPage(site);
    try {
      await mount(page, 'window.__ready.then(() => { location.href = "/nav"; });');
      await page.waitForSelector('[data-mcp-app-note]', { timeout: 6_000 });
      expect(await page.textContent('[data-mcp-app-note]')).toContain('navigate');
      expect(await page.$('iframe')).toBeNull();
      // The declared residual (docs/fy-render.md gap 1): the frame's own navigation is a request that was made.
      expect(site.ledger.some(hit => hit.path === '/nav')).toBe(true);
    } finally {
      await page.close();
      await site.stop();
    }
  });

  test.concurrent('should hold a second app load to one frame: a re-mount replaces, never adds', async () => {
    const page = await newPage();
    try {
      await mount(page, '');
      await ready(page);
      await mount(page, '');
      await ready(page);
      expect(await page.$$('iframe')).toHaveLength(1);
    } finally {
      await page.close();
    }
  });
});
