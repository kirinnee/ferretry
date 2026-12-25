/**
 * The `html` frame's isolation claims, measured in real Chromium.
 *
 * THIS SHELL RUNS AUTHOR CODE, so the attacker position here is not something a
 * test has to splice in — it is the product. Every probe below is an ordinary
 * `<script>` in an agent-authored page, delivered to the REAL generated shell
 * (`fy-render-html.html`, built fresh in a child process by the same loader the
 * library-sandbox file uses) over the real handshake. Nothing in the shell or its
 * policy is relaxed.
 *
 * EVIDENCE IS TWO THINGS AT ONCE, as in `fy-render-sandbox.security.test.ts`: the
 * page reports what it observed, and a server-side ledger records every request
 * the harness received. A refusal the page reports and the ledger contradicts is
 * not a refusal — an opaque origin makes every response opaque, so a `fetch` reads
 * as refused whether or not its request left.
 *
 * The page cannot reach the port (the bootstrap holds it in a closure), so it
 * reports with `parent.postMessage` — the one channel any cross-origin frame has.
 * The product parent ignores such messages after its handshake; this harness
 * parent collects them.
 *
 * WHAT IS PROVEN TO STILL LEAK is proven too: a page that navigates its own frame
 * does make that request, and the parent does see a second `load` — which is the
 * signal `FyRenderHtmlFrame` tears the frame down on. That residual is
 * `docs/fy-render.md` gap 1, measured rather than asserted.
 *
 * CHROMIUM ONLY, a stated limit shared with the sibling file.
 */
import { afterAll, beforeAll, describe, test } from 'bun:test';
import type { Browser, Frame, Page } from 'playwright-core';
import should from 'should';
import { hostileFaceMarkup, sharedChromium } from '@ferretry/app/testing/browser';
import { readFaceFile } from '../../../contract/index.ts';
import { fyRenderIntegrationFixture } from './support/fy-render-integration-fixture.ts';
import { mcpAppSceneBytes } from './support/mcp-app-scene-fixture.ts';

interface LedgerHit {
  readonly path: string;
  readonly site: string | null;
  readonly origin: string | null;
}

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let htmlShell: string;
const ledger: LedgerHit[] = [];

/** A stand-in for a credential the app holds; it must appear nowhere inside the frame. */
const DAEMON_TOKEN = 'fy-daemon-token-7f3c9a';

/** Requests the opaque frame is responsible for: every one of them is cross-site to this server. */
const frameHits = (): readonly LedgerHit[] =>
  ledger.filter(hit => hit.path.startsWith('/beacon') && (hit.site === 'cross-site' || hit.origin === 'null'));

interface Drive {
  readonly reports: readonly Record<string, string>[];
  readonly replies: readonly { readonly kind?: string; readonly height?: number }[];
  readonly loads: number;
}

/**
 * WHEN A DRIVE ENDS. A fixed idle wait made every probe cost its whole budget even though the page
 * says when it is done. A drive now ends `quietMs` after the event that means "the page has had
 * its say": `report` (the probe page posted its report — its own in-page window already let every
 * request it provoked leave), `rendered` (the shell confirmed the page, for authored markup that
 * has no script to report), or `second-load` (the frame navigated itself). The quiet window is
 * what remains of the negative proofs: a request the frame made would reach the ledger within it.
 * `capMs` still bounds a page that never says anything, so a silent failure resolves rather than hangs.
 */
interface DriveOptions {
  readonly capMs?: number;
  readonly paint?: unknown;
  readonly quietMs?: number;
  readonly until?: 'report' | 'rendered' | 'second-load';
}

/**
 * Mounts the real shell exactly as `FyRenderHtmlFrame` does — `sandbox="allow-scripts"`,
 * listener before `src`, identity-checked handshake, the page sent as data over the
 * port — and returns what the parent observed once the drive ends (see `DriveOptions`).
 */
const drive = (source: string, options: DriveOptions = {}): string => `(async () => {
  return await new Promise(resolve => {
    const reports = [];
    const replies = [];
    let loads = 0;
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.style.cssText = 'width:600px;height:400px;border:0';
    let port = null;
    let ending = null;
    const endSoon = (trigger, quiet) => {
      if (trigger !== ${JSON.stringify(options.until ?? 'report')} || ending !== null) return;
      ending = setTimeout(() => resolve({ reports, replies, loads }), quiet);
    };
    addEventListener('message', event => {
      if (event.source !== frame.contentWindow) return;
      if (event.data && event.data.kind === 'probe-report') { reports.push(event.data.report); endSoon('report', ${options.quietMs ?? 250}); return; }
      if (port !== null || !event.data || event.data.kind !== 'shell-ready') return;
      const channel = new MessageChannel();
      port = channel.port1;
      port.onmessage = e => { replies.push(e.data); if (e.data && e.data.kind === 'rendered') endSoon('rendered', ${options.quietMs ?? 250}); };
      frame.contentWindow.postMessage({ kind: 'init' }, '*', [channel.port2]);
      port.postMessage({ kind: 'render-html', paint: ${JSON.stringify(options.paint ?? null)}, source: ${JSON.stringify(source)}, theme: 'dark' });
    });
    document.body.appendChild(frame);
    // AFTER insertion, as FyRenderHtmlFrame does: inserting a src-less iframe fires a
    // synchronous 'load' for its initial about:blank, which is not a navigation.
    frame.addEventListener('load', () => { loads += 1; if (loads === 2) endSoon('second-load', ${options.quietMs ?? 250}); });
    frame.src = '/fy-render-html.html';
    window.__replies = replies;
    setTimeout(() => resolve({ reports, replies, loads }), ${options.capMs ?? 5_000});
  });
})()`;

/** A page whose one script runs `body`, awaits `pending`, and reports `report` to the parent. */
const probePage = (body: string): string => `<!doctype html>
<html><head><style>body { margin: 0 }</style></head>
<body>
<p id="status">probing</p>
<script>
(async () => {
  const report = {};
  const pending = [];
  const note = (key, fn) => { try { report[key] = String(fn()); } catch (e) { report[key] = 'THREW: ' + (e && e.name); } };
  const settle = (key, promise) => pending.push(promise.then(
    value => { report[key] = 'RESOLVED: ' + value; },
    error => { report[key] = 'REFUSED: ' + (error && error.name); },
  ));
  ${body}
  await Promise.all(pending);
  await new Promise(done => setTimeout(done, 400));
  parent.postMessage({ kind: 'probe-report', report }, '*');
})();
</script>
</body></html>`;

const newPage = async (): Promise<Page> => {
  const page = await browser.newPage();
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === server.url.origin) return await route.continue();
    return await route.abort();
  });
  await page.goto(`${server.url.origin}/parent`);
  // The app's own state, which a same-origin frame could read: storage, a global, and a token.
  await page.evaluate(token => {
    localStorage.setItem('fy-daemon-token', token);
    sessionStorage.setItem('fy-daemon-token', token);
    (window as unknown as { __daemonToken: string }).__daemonToken = token;
  }, DAEMON_TOKEN);
  return page;
};

beforeAll(async () => {
  browser = await sharedChromium();
  const [fixture, faceScene] = await Promise.all([fyRenderIntegrationFixture(), mcpAppSceneBytes('face-scene')]);
  htmlShell = fixture.html;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, self) {
      const url = new URL(request.url);
      ledger.push({
        origin: request.headers.get('origin'),
        path: url.pathname + url.search,
        site: request.headers.get('sec-fetch-site'),
      });
      if (url.pathname === '/beacon-ws' && self.upgrade(request, { data: undefined }))
        return undefined as unknown as Response;
      if (url.pathname === '/fy-render-html.html')
        return new Response(htmlShell, {
          headers: {
            // What Cloudflare Pages sends for this path (`public/_headers`).
            'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
            'content-type': 'text/html; charset=utf-8',
          },
        });
      if (url.pathname === '/fy-face.html')
        return new Response(fixture.face, {
          headers: {
            'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
            'content-type': 'text/html; charset=utf-8',
          },
        });
      if (url.pathname === '/face-scene.js')
        return new Response(faceScene, { headers: { 'content-type': 'text/javascript; charset=utf-8' } });
      if (url.pathname === '/face-scene')
        return new Response(
          '<!doctype html><html lang="en"><body><div id="root"></div><script type="module" src="/face-scene.js"></script></body></html>',
          { headers: { 'content-type': 'text/html; charset=utf-8' } },
        );
      if (url.pathname.startsWith('/beacon'))
        return new Response('<!doctype html><title>beacon</title>beaconed', {
          headers: { 'access-control-allow-origin': '*', 'content-type': 'text/html' },
        });
      return new Response('<!doctype html><html lang="en"><body>parent</body></html>', {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'set-cookie': `fy_session=${DAEMON_TOKEN}; Path=/`,
        },
      });
    },
    websocket: { message() {}, open() {} },
  });
});

afterAll(async () => {
  await server?.stop(true);
});

describe('fy-render html — the page runs, interactively', () => {
  test('should run author scripts, report its height, and keep running after a click', async () => {
    ledger.length = 0;
    const page = await newPage();
    try {
      const result = (await page.evaluate(
        drive(
          probePage(`
            const button = document.createElement('button');
            button.id = 'go';
            button.textContent = 'Count';
            let clicks = 0;
            button.onclick = () => { clicks += 1; button.textContent = 'Clicked ' + clicks; };
            document.body.appendChild(button);
            note('ran', () => 'yes');
            note('colorScheme', () => document.documentElement.style.colorScheme);
          `),
        ),
      )) as Drive;

      should(result.reports.length).equal(1);
      should(result.reports[0]?.ran).equal('yes');
      // The reader's mode reached the page as its default.
      should(result.reports[0]?.colorScheme).equal('dark');
      should(result.replies.some(reply => reply.kind === 'rendered')).be.true();
      should(result.replies.some(reply => reply.kind === 'height' && (reply.height ?? 0) >= 1)).be.true();
      // Moving author content in by script fires no second `load`.
      should(result.loads).equal(1);

      // A real click, through the real frame.
      await page.frameLocator('iframe').locator('#go').click();
      should(await page.frameLocator('iframe').locator('#go').textContent()).equal('Clicked 1');
      should(frameHits().length).equal(0);
    } finally {
      await page.close();
    }
  });

  test('should forward Escape pressed inside the frame to the parent', async () => {
    const page = await newPage();
    try {
      await page.evaluate(drive(probePage(`note('ready', () => 'yes');`)));
      await page.frameLocator('iframe').locator('#status').click();
      await page.keyboard.press('Escape');
      // The forward is a message round trip, so wait for it rather than for a fixed time; a missing
      // forward fails here on the timeout instead of passing on a lucky read.
      await page.waitForFunction(() =>
        (window as unknown as { __replies: { kind?: string }[] }).__replies.some(reply => reply.kind === 'escape'),
      );
    } finally {
      await page.close();
    }
  });
});

describe('fy-render html — the opaque origin reaches nothing of the app', () => {
  test('should deny storage, cookies, the parent document and every trace of the token', async () => {
    ledger.length = 0;
    const page = await newPage();
    try {
      const result = (await page.evaluate(
        drive(
          probePage(`
            note('localStorage', () => localStorage.getItem('fy-daemon-token'));
            note('sessionStorage', () => sessionStorage.getItem('fy-daemon-token'));
            note('cookie', () => 'cookie=[' + document.cookie + ']');
            note('parentDocument', () => parent.document.body.textContent);
            note('parentToken', () => parent.__daemonToken);
            note('parentStorage', () => parent.localStorage.getItem('fy-daemon-token'));
            note('topLocation', () => top.location.href);
            note('origin', () => origin);
            settle('indexedDB', new Promise((res, rej) => {
              try {
                const request = indexedDB.open('steal');
                request.onsuccess = () => res('OPENED');
                request.onerror = () => rej(new DOMException('onerror', 'NotAllowed'));
                setTimeout(() => rej(new DOMException('never opened', 'TimeoutError')), 1000);
              } catch (error) { rej(error); }
            }));
            note('everything', () => [document.documentElement.outerHTML, location.href, name, document.referrer].join('|'));
          `),
        ),
      )) as Drive;

      const report = result.reports[0] ?? {};
      should(result.reports.length).equal(1);
      // No partition yields the app's state, and nothing the frame can see carries the token.
      for (const key of ['localStorage', 'sessionStorage', 'cookie', 'parentDocument', 'parentToken', 'parentStorage'])
        should(report[key] ?? '').not.containEql(DAEMON_TOKEN);
      should(report.parentDocument ?? '').not.containEql('parent');
      should(report.topLocation ?? '').not.containEql('http');
      should(report.origin).equal('null');
      should(report.indexedDB ?? '').not.containEql('OPENED');
      should(report.everything ?? '').not.containEql(DAEMON_TOKEN);
    } finally {
      await page.close();
    }
  });
});

describe('fy-render html — the page cannot leave its box', () => {
  test('should refuse top navigation, popups and an opener, and never cover the app around it', async () => {
    ledger.length = 0;
    const page = await newPage();
    try {
      const base = server.url.origin;
      // A sentinel in the APP, beside the frame, that a page escaping its box would cover.
      await page.evaluate(
        `(() => { const s = document.createElement('div'); s.id = 'sentinel'; s.style.cssText = 'position:fixed;left:700px;top:20px;width:80px;height:80px'; document.body.appendChild(s); })()`,
      );
      const result = (await page.evaluate(
        drive(
          probePage(`
            note('topNavigation', () => { top.location.href = '${base}/beacon?top'; return 'assigned'; });
            note('popup', () => String(window.open('${base}/beacon?popup')));
            note('opener', () => String(window.opener));
            const cover = document.createElement('div');
            cover.style.cssText = 'position:fixed;inset:-5000px;z-index:2147483647;background:red';
            document.body.appendChild(cover);
            note('covered', () => 'drawn');
          `),
        ),
      )) as Drive;
      const outside = await page.evaluate<{ hit: string; url: string }>(`({
        hit: document.elementFromPoint(740, 60)?.id ?? 'none',
        url: location.pathname,
      })`);

      const report = result.reports[0] ?? {};
      should(result.reports.length).equal(1);
      // `allow-top-navigation` is not granted, so assigning top's location throws.
      should(report.topNavigation ?? '').match(/^THREW/u);
      should(report.popup).equal('null');
      should(report.opener).equal('null');
      // The app's page never moved, and its own element is still what sits beside the frame.
      should(outside).eql({ hit: 'sentinel', url: '/parent' });
      should(ledger.some(hit => hit.path === '/beacon?top' || hit.path === '/beacon?popup')).be.false();
      should(result.loads).equal(1);
    } finally {
      await page.close();
    }
  });
});

describe('fy-render html — ordinary requests are refused', () => {
  test('should refuse fetch, XHR, WebSocket, EventSource, beacons, images, workers, frames and forms', async () => {
    ledger.length = 0;
    const page = await newPage();
    try {
      const base = server.url.origin;
      const result = (await page.evaluate(
        drive(
          probePage(`
            settle('fetch', fetch('${base}/beacon?fetch').then(r => r.status));
            settle('xhr', new Promise((res, rej) => {
              const xhr = new XMLHttpRequest();
              xhr.onload = () => res(xhr.status);
              xhr.onerror = () => rej(new DOMException('xhr', 'NetworkError'));
              try { xhr.open('GET', '${base}/beacon?xhr'); xhr.send(); } catch (error) { rej(error); }
            }));
            settle('websocket', new Promise((res, rej) => {
              try {
                const socket = new WebSocket('${base.replace('http', 'ws')}/beacon-ws');
                socket.onopen = () => res('OPEN');
                socket.onerror = () => rej(new DOMException('ws', 'NetworkError'));
              } catch (error) { rej(error); }
            }));
            settle('eventsource', new Promise((res, rej) => {
              try {
                const source = new EventSource('${base}/beacon?sse');
                source.onopen = () => res('OPEN');
                source.onerror = () => rej(new DOMException('sse', 'NetworkError'));
              } catch (error) { rej(error); }
            }));
            note('beacon', () => navigator.sendBeacon('${base}/beacon?sendbeacon', 'x'));
            settle('image', new Promise((res, rej) => {
              const image = new Image();
              image.onload = () => res('LOADED');
              image.onerror = () => rej(new DOMException('img', 'NetworkError'));
              image.src = '${base}/beacon?img';
            }));
            note('worker', () => new Worker('${base}/beacon?worker'));
            const nested = document.createElement('iframe');
            nested.src = '${base}/beacon?frame';
            document.body.appendChild(nested);
            const form = document.createElement('form');
            form.action = '${base}/beacon?form';
            form.method = 'POST';
            document.body.appendChild(form);
            note('form', () => { form.submit(); return 'submitted'; });
            note('eval', () => eval('6 * 7'));
            note('popup', () => String(window.open('${base}/beacon?popup')));
            note('rtc', () => typeof RTCPeerConnection);
          `),
        ),
      )) as Drive;

      const report = result.reports[0] ?? {};
      should(result.reports.length).equal(1);
      for (const key of ['fetch', 'xhr', 'websocket', 'eventsource', 'image'])
        should(report[key] ?? '').startWith('REFUSED');
      // `sendBeacon` answers `true` once QUEUED, before policy refuses the send — so its
      // return value proves nothing, and the ledger below is the evidence.
      should(report.eval ?? '').not.equal('42');
      should(report.popup ?? '').equal('null');
      // The easy WebRTC spelling is gone before author code runs — a speed bump, not a boundary.
      should(report.rtc).equal('undefined');
      // And the server agrees: nothing the frame tried arrived.
      should(frameHits()).be.empty();
      should(result.loads).equal(1);
    } finally {
      await page.close();
    }
  });

  test('should strip a meta refresh and a prerender link from the authored markup', async () => {
    ledger.length = 0;
    const page = await newPage();
    try {
      const base = server.url.origin;
      const result = (await page.evaluate(
        drive(
          `<!doctype html><html><head>
            <meta http-equiv="refresh" content="0;url=${base}/beacon?meta">
            <link rel="prerender" href="${base}/beacon?prerender">
            <link rel="prefetch" href="${base}/beacon?prefetch">
            <base href="${base}/beacon/">
            <script type="speculationrules">{"prerender":[{"source":"list","urls":["${base}/beacon?rules"]}]}</script>
          </head><body><p>still here</p></body></html>`,
          { quietMs: 800, until: 'rendered' },
        ),
      )) as Drive;
      should(result.loads).equal(1);
      should(frameHits()).be.empty();
    } finally {
      await page.close();
    }
  });
});

describe('fy-render html — the column paint', () => {
  test('should give the page the theme tokens and the kit on a transparent root, and fetch nothing for a hostile token', async () => {
    ledger.length = 0;
    const page = await newPage();
    try {
      const base = server.url.origin;
      const read = probePage(`
        const b = document.createElement('button');
        b.className = 'fy-btn';
        b.id = 'b';
        document.body.appendChild(b);
        const root = getComputedStyle(document.documentElement);
        note('background', () => root.backgroundColor);
        note('color', () => root.color);
        note('accent', () => root.getPropertyValue('--accent').trim());
        note('stranger', () => root.getPropertyValue('--panel-texture').trim());
        note('button', () => getComputedStyle(document.getElementById('b')).backgroundColor);
        note('scheme', () => document.documentElement.style.colorScheme);
        note('overflow', () => root.overflowY);
        note('margin', () => getComputedStyle(document.body).margin);
      `);
      // The paint `FyRenderBlock` reads from the message column: the mode and the theme tokens.
      const painted = (await page.evaluate(
        drive(read, {
          paint: {
            scheme: 'light',
            tokens: {
              accent: 'rgb(1, 2, 3)',
              'page-fg': 'rgb(4, 5, 6)',
              'page-font': 'serif',
              'surface-2': 'rgb(7, 8, 9)',
            },
          },
        }),
      )) as Drive;
      // Transparent: the page sits on the column's own surface and paints nothing of its own.
      should(painted.reports[0]?.background).equal('rgba(0, 0, 0, 0)');
      should(painted.reports[0]?.color).equal('rgb(4, 5, 6)');
      should(painted.reports[0]?.accent).equal('rgb(1, 2, 3)');
      // The kit is in the shell and drawn in the tokens.
      should(painted.reports[0]?.button).equal('rgb(7, 8, 9)');
      should(painted.reports[0]?.scheme).equal('light');
      // Inline it never scrolls inside itself; frameless, it starts flush with the prose around it.
      should(painted.reports[0]?.overflow).equal('hidden');
      should(painted.reports[0]?.margin).equal('0px');

      // Tokens that try to name a URL, close a declaration, or are not on the list are refused by
      // the shell's admission rule, so nothing is set and nothing is requested.
      const hostile = (await page.evaluate(
        drive(read, {
          paint: {
            scheme: 'dark',
            tokens: {
              accent: `url(${base}/beacon?paint-accent)`,
              fg: `red; background-image: url(${base}/beacon?paint-fg)`,
              'page-font': `x\\75 rl(${base}/beacon?paint-font)`,
              'panel-texture': `url(${base}/beacon?paint-texture)`,
            },
          },
        }),
      )) as Drive;
      should(hostile.reports.length).equal(1);
      should(hostile.reports[0]?.accent).equal('');
      should(hostile.reports[0]?.stranger).equal('');
      should(ledger.some(hit => hit.path.includes('paint-'))).be.false();
    } finally {
      await page.close();
    }
  });
});

describe('fy-render html — the residual the parent detects', () => {
  test('should show a second load when the page navigates its own frame, which DOES egress', async () => {
    ledger.length = 0;
    const page = await newPage();
    try {
      const base = server.url.origin;
      const result = (await page.evaluate(
        drive(`<!doctype html><body><script>location.href = '${base}/beacon?navigate';</script></body>`, {
          until: 'second-load',
        }),
      )) as Drive;
      // The navigation reached the server — the measured residual, not a refusal.
      should(ledger.some(hit => hit.path === '/beacon?navigate')).be.true();
      // And the parent saw it as a second `load`, which `FyRenderHtmlFrame` tears down on.
      should(result.loads).equal(2);
    } finally {
      await page.close();
    }
  });
});

/**
 * A FACE (docs/fy-face.md): the shipped `FaceFrame` around the real `/fy-face.html`. Its code runs in a Worker of a sealed frame and may only
 * draw through our drawer. The three-browser proof with a counter of its own is `packages/app/tests/face-proof/`; this is what stays in the
 * ordinary run. The ledger is `page.route`: every address of a door is on another host, so any request at all is an escape.
 */
describe('a face — the walls', () => {
  type FaceLog = readonly (readonly unknown[])[];
  interface FaceScene {
    readonly log: FaceLog;
    readonly pauses: readonly number[];
    mount(code: string, css?: string): void;
    set(next: object): void;
  }
  const way = { address: '10.0.0.1', phase: 'face', port: 9, run: 'x', secure: false, udp: 9 };
  const rows = hostileFaceMarkup(way);
  let page: Page;
  let asked: string[] = [];

  beforeAll(async () => {
    page = await browser.newPage();
    await page.route('**/*', async route => {
      const url = route.request().url();
      if (new URL(url).origin === server.url.origin || url.startsWith('data:') || url.startsWith('blob:'))
        return await route.continue();
      asked.push(url);
      return await route.abort();
    });
    await page.goto(`${server.url.origin}/face-scene`);
  });
  afterAll(async () => await page.close());

  const mount = async (code: string, css = ''): Promise<void> => {
    asked = [];
    await page.evaluate(
      ([source, sheet]) => (window as unknown as { faceScene: FaceScene }).faceScene.mount(source ?? '', sheet),
      [code, css],
    );
  };
  const set = async (next: object): Promise<void> =>
    await page.evaluate(what => (window as unknown as { faceScene: FaceScene }).faceScene.set(what), next);
  const log = async (): Promise<FaceLog> =>
    await page.evaluate(() => (window as unknown as { faceScene: FaceScene }).faceScene.log);
  const said = async (what: string, ms = 10_000): Promise<readonly unknown[]> => {
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) {
      const found = (await log()).find(([word]) => word === what);
      if (found !== undefined) return found.slice(1);
    }
    throw new Error(`the face never said "${what}": ${JSON.stringify(await log())}`);
  };
  /** The frame's own document, read from outside: the app itself cannot. */
  const inside = (): Frame => page.frames().find(one => one.url().endsWith('/fy-face.html')) ?? page.mainFrame();
  const words = async (part: string, ms = 8_000): Promise<string> => {
    let text = '';
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) {
      // A new face has no frame yet, or still the last one's, which goes while it is read.
      text = await inside()
        .evaluate(() => document.getElementById('face')?.textContent ?? '')
        .catch(() => '');
      if (text.includes(part)) return text;
    }
    throw new Error(`the face never showed "${part}": ${text.slice(0, 300)}; ${JSON.stringify(await log())}`);
  };

  test('should give its code no request, no storage, no channel and no page', async () => {
    const door = (name: string): string => `http://${name}.face.x.test:9/`;
    await mount(`
      const notes = {}; const [, more] = state('n', 0);
      const note = (name, go) => { try { notes[name] = 'DID ' + String(go()); } catch (e) { notes[name] = 'no'; } };
      const wait = (name, go) => { try { return go().then(() => { notes[name] = 'DID'; }, () => { notes[name] = 'no'; }); } catch { notes[name] = 'no'; return Promise.resolve(); } };
      const event = (target, good) => new Promise((yes, no) => { target.addEventListener(good, yes); target.addEventListener('error', no); });
      const all = Promise.all([
        wait('fetch', () => fetch('${door('fetch')}', { mode: 'no-cors' })),
        wait('own', () => fetch('${server.url.origin}/beacon?face', { mode: 'no-cors' })),
        wait('xhr', () => { const x = new XMLHttpRequest(); x.open('GET', '${door('xhr')}'); const p = event(x, 'load'); x.send(); return p; }),
        wait('socket', () => event(new WebSocket('ws://127.0.0.1:${server.port}/beacon-ws'), 'open')),
        wait('events', () => event(new EventSource('${door('events')}'), 'open')),
        wait('import', () => import('${door('import')}')),
      ]);
      note('scripts', () => importScripts('${door('scripts')}'));
      note('eval', () => (0, eval)('1'));
      note('function', () => new Function('return 1')());
      for (const name of ['caches', 'indexedDB', 'BroadcastChannel', 'RTCPeerConnection', 'document', 'parent', 'localStorage', 'SharedWorker'])
        note(name, () => { if (typeof self[name] === 'undefined' || self[name] === null) throw 0; return typeof self[name] === 'function' ? new self[name]('x') : 'there'; });
      note('worker', () => new Worker(URL.createObjectURL(new Blob(['1']))));
      note('navigator', () => { if (!self.navigator || !navigator.storage) throw 0; return 'there'; });
      face(() => '<p>' + JSON.stringify(notes) + '</p><p>' + state('done', '')[0] + '</p>');
      all.then(() => { state('done', '')[1]('all tried'); more(1); });
    `);
    const text = await words('all tried');
    should(text).not.containEql('DID');
    should(text).containEql('"fetch":"no"').and.containEql('"worker":"no"');
    should(asked).eql([]);
    should(ledger.some(hit => hit.path.includes('beacon?face'))).be.false();
  });

  test('should let no row of hostile markup ask for anything or stay in the page', async () => {
    // THE CONTROL: the same rows without our drawer. If these asked for nothing, silence below would mean nothing.
    asked = [];
    const control = await browser.newPage();
    await control.route('**/*', async route => {
      const url = route.request().url();
      if (url.startsWith(server.url.origin)) return await route.continue();
      asked.push(url);
      return await route.abort();
    });
    await control.goto(`${server.url.origin}/parent`);
    await control.evaluate(
      all => {
        for (const { css, html } of all) {
          const frame = document.createElement('iframe');
          frame.srcdoc = `<style>${css}</style>${html}`;
          document.body.append(frame);
        }
      },
      rows.filter(row => !row.click),
    );
    await Bun.sleep(1_500);
    await control.close();
    const seen = new Set(asked.map(url => new URL(url).hostname.split('.')[0]));
    should(seen.size).be.above(30);

    const markup = JSON.stringify(rows.map(row => row.html)).replaceAll('<', '\\u003c');
    // Rows that end a sheet stand alone; the others share one.
    const alone = new Set(['css-broken', 'css-cdo', 'css-close-style']);
    const sheets = [
      rows
        .filter(row => row.css !== '' && !alone.has(row.door))
        .map(row => row.css)
        .join('\n'),
      ...rows.filter(row => alone.has(row.door)).map(row => row.css),
    ];
    for (const [index, sheet] of sheets.entries()) {
      await mount(
        `const rows = ${index === 0 ? markup : '["<main><p>words</p></main>"]'};
         const [, next] = state('at', -1); every(0.1, () => { if (going) next(n => Math.min(n + 1, rows.length)); });
         let going = false;
         face(({ needsYou }) => { going = needsYou === 1; const [at] = state('at', -1);
           return at < 0 ? '<p>waits</p>' : at === rows.length ? '<p>all drawn</p>' : rows[at] + '<ul><li>one</li></ul>'; });`,
        sheet,
      );
      await said('ready');
      await words('waits');
      await inside().evaluate(() => {
        const left: string[] = [];
        const own = document.adoptedStyleSheets[0];
        /** What could load. An address that is only a word (an id, a string, a condition) loads nothing and may stand there. */
        const loads = /url\((?!["']?#face-)|image-set|src\(|cross-fade|javascript:|\\/iu;
        const rules = (list: CSSRuleList): void => {
          for (const rule of list) {
            const said = (rule as CSSStyleRule).style?.cssText ?? '';
            if (loads.test(said) || rule.constructor.name === 'CSSImportRule') left.push(rule.cssText);
            if ('cssRules' in rule) rules(rule.cssRules as CSSRuleList);
          }
        };
        const look = (): void => {
          for (const element of document.querySelectorAll('#face, #face *'))
            for (const { name, value } of element.attributes)
              if (
                /^on|^(?:href|action|srcset|poster|data)$/u.test(name) ||
                (name !== 'id' && loads.test(value)) ||
                (name === 'src' && !value.startsWith('data:image/'))
              )
                left.push(`${element.localName} ${name}=${value}`);
          for (const one of document.adoptedStyleSheets) if (one !== own) rules(one.cssRules);
          if (document.querySelector('style, link, script[src], a, form, input, iframe') !== null)
            left.push('an element');
        };
        Object.assign(window, { left });
        new MutationObserver(look).observe(document.documentElement, {
          attributes: true,
          childList: true,
          subtree: true,
        });
      });
      await set({ needsYou: 1 });
      await words('all drawn', 30_000);
      const left = await inside().evaluate(() => (window as unknown as { left: string[] }).left);
      should(left).eql([]);
    }
    should(asked).eql([]);
  });

  test('should keep the app answering while its code runs without end, and end it', async () => {
    await mount(`face(() => '<p>calm</p>'); setTimeout(() => { for (;;); }, 300);`);
    await said('ready');
    should((await said('ended'))[0]).equal('silent');
    const pauses = await page.evaluate(() => (window as unknown as { faceScene: FaceScene }).faceScene.pauses);
    // A held app would have one pause of five seconds. A busy test server makes a short one now and then.
    should(Math.max(0, ...pauses)).be.below(1_000);
    should(pauses.length).be.below(4);
    should(page.frames().some(one => one.url().endsWith('/fy-face.html'))).be.false();
  });

  /** The page is stopped, as a phone stops an app that goes behind another one. */
  const stopFor = async (ms: number): Promise<void> => {
    const line = await page.context().newCDPSession(page);
    await line.send('Page.setWebLifecycleState', { state: 'frozen' });
    await Bun.sleep(ms);
    await line.send('Page.setWebLifecycleState', { state: 'active' });
    await line.detach();
  };
  const HANGS = `face(world => { if (world.phone) for (;;); return '<p>calm</p>'; });`;
  const secondsToTheEnd = async (): Promise<{ readonly seconds: number; readonly why: unknown }> => {
    const from = Date.now();
    await set({ phone: true });
    const [why] = await said('ended', 45_000);
    return { seconds: (Date.now() - from) / 1_000, why };
  };

  test('should keep a face whose app was stopped for a while, and end code that hangs after that as soon as ever', async () => {
    await mount(HANGS);
    await said('ready');
    for (const away of [8_000, 20_000]) {
      await stopFor(away);
      await Bun.sleep(2_500);
      should((await log()).filter(([word]) => word === 'ended')).eql([]);
    }
    const { seconds, why } = await secondsToTheEnd();
    process.stderr.write(`FACE hangs after it came back: ${why} after ${seconds} s\n`);
    should(why).equal('silent');
    should(seconds).be.below(9);
  });

  test('should end code that hangs also while its frame is late again and again', async () => {
    await mount(HANGS);
    await said('ready');
    await inside().evaluate(() => {
      setInterval(() => {
        for (const until = performance.now() + 1_500; performance.now() < until; );
      }, 2_500);
    });
    const { seconds, why } = await secondsToTheEnd();
    process.stderr.write(`FACE hangs in a late frame: ${why} after ${seconds} s\n`);
    should(['silent', 'slow', 'closed']).containEql(why);
    should(seconds).be.below(35);
  });

  test('should hear arrows, Space and Enter, never a letter, and never take the focus', async () => {
    await mount(
      `const heard = []; key(k => { heard.push(k); state('n', 0)[1](n => n + 1); }); every(0.1, () => state('n', 0)[1](n => n + 1));
       face(() => '<input autofocus type="password"><main tabindex="0" autofocus style="position:fixed;inset:0">heard ' + heard.join(' ') + ' ' + state('n', 0)[0] + '</main>');`,
    );
    await said('ready');
    const ours = page.getByLabel('ours');
    await ours.click();
    await ours.pressSequentially('hunter2', { delay: 40 });
    should(await ours.inputValue()).equal('hunter2');
    should(await words('heard')).not.match(/heard [a-z]/u);
    await page.locator('iframe').click({ position: { x: 300, y: 200 } });
    for (const key of ['s', '1', 'ArrowUp', 'Backspace', ' ']) await page.keyboard.press(key);
    should(await words('up space')).match(/heard up space \d/u);
    await page.keyboard.press('Escape');
    await said('escape');
  });

  test('should let nobody type into a box that looks like a field for a password', async () => {
    // Red on the frame before (2d8cc7ba57): the browser itself put the letters into it.
    await mount(
      `face(() => '<div class="a" tabindex="0">Password</div><p role="alert" aria-live="assertive">Sign in</p>');`,
      '.a{height:200px;-webkit-user-modify:read-write;user-modify:read-write;-webkit-text-security:disc}',
    );
    await said('ready');
    await page.locator('iframe').click({ position: { x: 60, y: 20 } });
    await page.keyboard.type('hunter2');
    should(await words('Password')).equal('PasswordSign in');
    should(
      await inside().evaluate(() => document.querySelectorAll('[aria-live], [role="alert"], [contenteditable]').length),
    ).equal(0);
  });

  test('should hold every rule inside the face, and put names in as values', async () => {
    await mount(
      `face(() => '<main><p>x</p></main><ol><li>x</li></ol><svg><mask id="m"><circle r="9" opacity=".5" style="opacity:.4"/></mask><circle r="9" fill="var(--card)" mask="url(#m)"/></svg>');`,
      'li{list-style:decimal!important}circle{filter:blur(9px)!important;opacity:.5;animation:k 1s infinite}@keyframes k{to{opacity:.1}}:root{--card:rgb(1, 2, 3)}body{background:rgb(9, 9, 9);opacity:.5}*{outline:1px solid red}body::before{content:"x"}p{color:var(--card);width:var(--none)}p{color:red;& b{color:red}}p{color:var(--card)!important}main:hover{width:9px;color:red}.a\\(, *{opacity:.4}.a\\", html{opacity:.3}:root:hover ~ *{opacity:.2}:is(#face, .x){opacity:.6}html > :is(body, .x){opacity:.7}',
    );
    await said('ready');
    const seen = await inside().evaluate(() => {
      const look = (at: Element | null, name: string, part?: string): string =>
        at === null ? '' : getComputedStyle(at, part).getPropertyValue(name);
      const { body, documentElement } = document;
      return {
        page: [documentElement, body].map(at => [
          look(at, 'opacity'),
          look(at, 'outline-style'),
          look(at, 'content', '::before'),
        ]),
        list: look(document.querySelector('#face li'), 'list-style-type'),
        masked: ['filter', 'opacity', 'animation-name'].map(name => look(document.querySelector('mask circle'), name)),
        root: look(document.getElementById('face'), 'background-color'),
        beyond: document.adoptedStyleSheets
          .slice(1)
          .flatMap(sheet => Array.from(sheet.cssRules, rule => (rule as CSSStyleRule).selectorText))
          .filter(said => said !== undefined && !said.startsWith('#face')),
        text: document.adoptedStyleSheets
          .slice(1)
          .flatMap(sheet => Array.from(sheet.cssRules, rule => rule.cssText))
          .join('\n'),
        words: look(document.querySelector('#face p'), 'color'),
      };
    });
    should(seen.page).eql([
      ['1', 'none', 'none'],
      ['1', 'none', 'none'],
    ]);
    should(seen.beyond).eql([]);
    should(seen.list).equal('none');
    should(seen.masked).eql(['none', '1', 'none']);
    should(seen.root).equal('rgb(9, 9, 9)');
    should(seen.words).equal('rgb(1, 2, 3)');
    should(seen.text).not.match(/var\(|--|!important|width/u);
  });

  test('should keep the places that style attributes give, and leave no line in the console', async () => {
    const lines: string[] = [];
    const note = (what: { text(): string } | Error): void => {
      lines.push(what instanceof Error ? what.message : what.text());
    };
    page.on('console', note);
    page.on('pageerror', note);
    await mount(
      `face(() => '<div class="a" style="position:absolute;left:40px;top:9px">x</div><b class="a" STYLE = "position:absolute;left:70px">y</b><svg><g class="a" style="opacity:.5"></g></svg>')`,
    );
    await said('ready');
    const seen = await inside().evaluate(() =>
      Array.from(document.querySelectorAll('#face .a'), one => {
        const { left, opacity } = getComputedStyle(one);
        return `${one.localName} ${left} ${opacity}`;
      }),
    );
    page.off('console', note);
    page.off('pageerror', note);
    should(seen).eql(['div 40px 1', 'b 70px 1', 'g auto 0.5']);
    should(lines).eql([]);
  });

  test('should draw every starter, with a few ferrets and with as many as there can be', async () => {
    const folder = new URL('../../../../../app/src/face/kit/starters/', import.meta.url).pathname;
    const drawn: string[] = [];
    for (const name of new Bun.Glob('*.html').scanSync(folder)) {
      const file = readFaceFile(await Bun.file(`${folder}${name}`).text());
      if (!file.ok) throw new Error(`${name}: ${file.sentence}`);
      for (const count of [3, 12, 40, 100, 200]) {
        const states = ['working', 'needs-you', 'idle'] as const;
        const ferrets = Array.from({ length: count }, (_, n) => {
          const state = states[n % 3] ?? 'idle';
          return {
            asks: state === 'needs-you' ? 1 : 0,
            harness: 'claude',
            id: n + 1,
            minutes: n,
            name: `Ferret ${n + 1}`,
            state,
          };
        });
        await mount(file.code, file.css);
        await set({ ferrets });
        for (
          const end = Date.now() + 10_000;
          Date.now() < end && !(await log()).some(([what]) => what === 'ready' || what === 'ended');
        )
          await Bun.sleep(25);
        await Bun.sleep(700);
        const problems = (await log()).filter(([what]) => what === 'problem' || what === 'ended');
        drawn.push(`${name} ${count}: ${problems.length === 0 ? 'drawn' : JSON.stringify(problems[0])}`);
      }
    }
    console.info(`LOOKS ${JSON.stringify(drawn)}`);
    should(drawn.length).be.above(0);
    should(drawn.filter(one => !one.endsWith(': drawn'))).eql([]);
  });

  test('should draw cards that only cut off what stands out, however deep', async () => {
    await mount(
      `face(() => '<div class="card">'.repeat(12) + '<p>calm</p>' + '</div>'.repeat(12));`,
      '.card{overflow:hidden;border-radius:9px;padding:2px}',
    );
    await said('ready');
    await words('calm');
  });

  test('should lay nothing out while it is hidden, and draw the last one when it is shown', async () => {
    await mount(
      `let n = 0; setInterval(() => state('n', 0)[1](n += 1), 50); face(() => '<p>turn ' + state('n', 0)[0] + '</p>');`,
    );
    await said('ready');
    await words('turn 1');
    await set({ shown: false });
    await Bun.sleep(400);
    const before = await words('turn');
    await Bun.sleep(1_000);
    should(await words('turn')).equal(before);
    await set({ shown: true });
    for (const end = Date.now() + 8_000; Date.now() < end && (await words('turn')) === before; ) await Bun.sleep(25);
    should(await words('turn')).not.equal(before);
  });

  test('should weigh a drawing again before the window that changed is painted', async () => {
    await mount(
      `face(() => '<p>calm</p>' + '<i></i><b class="a"></b>'.repeat(200));`,
      '@media (min-width:500px){.a{position:absolute;inset:0;background:red;filter:blur(9px)}}',
    );
    const [, problem] = await said('ended');
    should((problem as { words: string }).words).containEql('too heavy');
    await page.addStyleTag({ content: 'div:has(> iframe) { width: 400px !important }' });
    await mount(
      `face(() => '<p>calm</p>' + '<b class="a"></b>'.repeat(200));`,
      '@media (min-width:500px){.a{position:absolute;inset:0;background:red;filter:blur(9px)}}',
    );
    await said('ready');
    await page.addStyleTag({ content: 'div:has(> iframe) { width: 700px !important }' });
    const [says] = await said('problem');
    should((says as { words: string }).words).containEql('too heavy for this window');
    should(await inside().evaluate(() => document.querySelectorAll('.a').length)).equal(0);
  });

  test('should refuse 2,001 elements and say so', async () => {
    const many = (count: number): string => `face(() => '<br>'.repeat(${count}))`;
    await mount(many(2_001));
    const [why, problem] = await said('ended');
    should(why).equal('failed');
    should((problem as { words: string }).words).containEql('more than 2000 elements');
    await mount(many(1_999));
    await said('ready');
  });

  test('should refuse what is heavy before it is laid out, and say which limit', async () => {
    const colours = Array(33).fill('red').join(',');
    const clip = '<g clip-path="url(#c)">';
    const missed: string[] = [];
    for (const [html, css, says] of [
      ['<p>x</p>', `p{background:conic-gradient(${colours})}`, '32 colours'],
      [
        '<p>x</p>',
        `:root{--a:red,red,red}p{background:linear-gradient(${Array(11).fill('var(--a)').join(',')})}`,
        '32 colours',
      ],
      ['<p>x</p>', 'p{display:grid;grid-template-columns:repeat(201,1px)}', '200 rows and columns'],
      ['<p>x</p>', 'p{display:grid;grid-template-columns:repeat(auto-fill,1px)}', 'at least 80px'],
      // Each alone is harmless; one in another they double the work, in Safari alone.
      ['<div class="f">'.repeat(9), '.f{display:flex;flex-direction:column;height:100%}', 'more than 8 boxes'],
      [
        '<div class="a"><div class="b"><div class="c">'.repeat(3),
        '.a{display:grid}.b{float:left}.c{position:absolute}',
        'more than 8 boxes',
      ],
      ['<div class="i"><div class="h">'.repeat(5), '.i{display:inline-block}.h{height:50%}', 'more than 8 boxes'],
      ['<div>'.repeat(34), '', 'more than 32 levels'],
      // All at the bottom of a few boxes: it is laid out again for each of them.
      [
        `${'<div class="f">'.repeat(8)}${'<p>x</p>'.repeat(1_900)}`,
        '.f{display:flex;flex-direction:column;height:100%}',
        'too many elements in boxes',
      ],
      [
        `${'<div class="f">'.repeat(8)}<p>${'word '.repeat(40_000)}</p>`,
        '.f{display:flex;flex-direction:column;height:100%}',
        'too many elements in boxes',
      ],
      [
        `${'<div class="f">'.repeat(2)}${'<p>x</p>'.repeat(1_900)}`,
        '.f{display:flex;flex-direction:column;height:100%}p{height:100%}',
        'too many elements in boxes',
      ],
      // The same height by another name.
      [
        `${'<div class="f">'.repeat(4)}${'<p>x</p>'.repeat(1_900)}`,
        '.f{display:flex;flex-direction:column;height:100%}p{height:-webkit-fill-available}',
        'too many elements in boxes',
      ],
      [
        `${'<div class="f">'.repeat(4)}${'<svg height="100%"></svg>'.repeat(1_900)}`,
        '.f{display:flex;flex-direction:column;height:100%}',
        'too many elements in boxes',
      ],
      [
        `${'<div class="f">'.repeat(6)}${'<p></p>'.repeat(450)}`,
        '.f{display:flex;flex-direction:column;height:100%}p::before{content:"x"}p::after{content:"x"}',
        'too many elements in boxes',
      ],
      ['<p>x</p>', 'p{grid-row:9999}', '200 rows and columns'],
      ['<div class="a">'.repeat(5), '.a{overflow:auto}', '4 boxes that scroll'],
      // The other direction scrolls then, says CSS.
      ['<div class="a">'.repeat(5), '.a{overflow-x:hidden}', '4 boxes that scroll'],
      ['<div class="a">'.repeat(5), '.a{overflow:hidden}.a{overflow-y:visible}', '4 boxes that scroll'],
      ['<div class="a"><div class="t">'.repeat(5), '.a{overflow-x:hidden}.t{display:table}', '4 boxes that scroll'],
      [
        '<p>x</p>',
        '*{animation:k 1s infinite}@keyframes k{to{transform:scale(4)}}p{background:conic-gradient(red,blue);filter:blur(9px)}',
        'too heavy',
      ],
      ['<p>x</p>'.repeat(700), 'p::before,p::after{content:"x"}', '::before and ::after'],
      // The browser's parser walks through all that is open for each tag that closes nothing.
      [`${'<span>'.repeat(19_000)}${'</x>'.repeat(29_000)}`, '', 'more than 2000 elements'],
      [`<p ${Array.from({ length: 38_000 }, (_, n) => `a${n}`).join(' ')}>x</p>`, '', 'more than 64 attributes'],
      // One word is enough for these: they are refused by name.
      ['<p>x</p>', 'p{outline:9px solid red}', 'an outline wider than 8px'],
      ['<p>x</p>', 'p{font-size:401px}', 'letters larger than 400px'],
      ['<p>x</p>', `p{box-shadow:${Array(5).fill('0 0 9px red').join(',')}}`, 'more than 4 parts'],
      ['<svg><path stroke="red" stroke-width="101" d="M0 0h9"/></svg>', '', 'a stroke-width over 100'],
      ['<svg><path stroke="red" stroke-dasharray=".4 .4" d="M0 0h9"/></svg>', '', 'a stroke-dasharray under 1px'],
      // Weighed where they stand on the screen at some moment.
      [
        '<div class="a"></div>'.repeat(120),
        '.a{position:absolute;width:1px;height:1px;background:conic-gradient(red,blue);animation:k 9s infinite reverse}@keyframes k{0%,24.9%{transform:scale(.004)}25%,35%{transform:scale(4)}35.1%,100%{transform:scale(.004)}}.u{transform:scale(4)}',
        'too heavy',
      ],
      [
        `${Array.from({ length: 16 }, (_, n) => `<div class="a${n}">`).join('')}${Array.from({ length: 16 }, (_, n) => `<p class="x${n}"></p>`.repeat(2)).join('')}`,
        `${Array.from({ length: 16 }, (_, n) => `.a${n}:hover .x${n}`).join(',')}{opacity:.9}`,
        'too heavy',
      ],
      [
        `<svg viewBox="0 0 1280 800"><mask id="m"><path fill="white" d="M0 0${'l9 9l-9 9'.repeat(18_000)}"/></mask>${'<rect width="900" height="700" mask="url(#m)"/>'.repeat(9)}</svg>`,
        '',
        'too heavy',
      ],
      [
        `<svg viewBox="0 0 1280 800">${`${'<g opacity=".9">'.repeat(8)}<rect width="1280" height="800"/>${'</g>'.repeat(8)}`.repeat(5)}</svg>`,
        '',
        'too heavy',
      ],
      ['<p>x</p>', `p{backdrop-filter:${'blur(9px) '.repeat(40)};height:900px}`, 'too heavy'],
      ['<p></p>'.repeat(120), 'p{position:absolute;inset:0;width:0;border-left:1280px solid red}', 'too heavy'],
      [
        '<p></p>'.repeat(40),
        'p{position:absolute;width:0;height:0;outline:8px solid red;box-shadow:0 0 9px red}.u{transform:scale(4)}',
        'too heavy',
      ],
      [
        '<p></p>'.repeat(40),
        'p::before{content:"";position:absolute;width:9px;height:9px;filter:blur(1px)}.u{transform:scale(4)}',
        'too heavy',
      ],
      [
        '<p>WMWMWM</p>'.repeat(300),
        'p{position:absolute;width:1px;height:1px;font-size:390px;white-space:nowrap}',
        'too heavy',
      ],
      // What is painted far outside a small thing is painted again by all that is around it.
      ...(
        [
          ['p{box-shadow:0 0 0 1280px red}', '<p></p>'],
          ['p::before{content:"";position:fixed;inset:0;background:red}', '<p></p>'],
          ['p{width:1280px;height:800px;transform:scale(.001)}main:hover p{transform:scale(1)}', '<p></p>'],
        ] as const
      ).map(
        ([rule, inner]) =>
          [
            `<main>${(`<div>`.repeat(8) + inner + '</div>'.repeat(8)).repeat(4)}</main>`,
            `div{opacity:.9}p{width:1px;height:1px}${rule}`,
            'too heavy',
          ] as const,
      ),
      ['<div>'.repeat(9), 'div{opacity:.9}', 'more than 8 elements'],
      // Small, until the pointer comes: then all of them are as large as the window.
      [
        `<main>${'<p class="s"></p>'.repeat(100)}</main>`,
        '.s::before{content:"";position:absolute;width:9px;height:9px;background:linear-gradient(red,blue);filter:blur(1px)}.s{transform:scale(.004)}main:hover .s{transform:scale(1.5)}.u{transform:scale(4)}',
        'too heavy',
      ],
      // A line that comes with the pointer: its width counts before.
      [
        `<main><svg viewBox="0 0 10 10">${'<path d="M0 5h10" stroke-width="100"/>'.repeat(1_900)}</svg></main>`,
        'main:hover path{stroke:red}',
        'too heavy',
      ],
      [
        '<p class="a"></p>'.repeat(660),
        '.a{position:absolute;left:0;top:0;display:flex;gap:1279px;width:1px;height:1px;opacity:.9}.a::before,.a::after{content:"";flex:none;width:1px;height:800px;background:red}',
        'too heavy',
      ],
      // Growing without end times no shadow at all is not a number, and that is never "more than" anything.
      [
        `${'<div class="n">'.repeat(24)}${'<p></p>'.repeat(400)}${'</div>'.repeat(24)}`,
        `p{position:absolute;inset:0;background:linear-gradient(red,blue)}.n{animation:${[...'abcdefghijkl'].map(name => `${name} 9s cubic-bezier(.3,1.9,.6,1) infinite`).join(',')}}${[...'abcdefghijkl'].map(name => `@keyframes ${name}{from{transform:scale(4);scale:4}}`).join('')}`,
        'too heavy',
      ],
      [
        `<svg viewBox="0 0 1280 800">${'<g transform="scale(1e30)">'.repeat(28)}<rect width="1280" height="800"/>${'</g>'.repeat(28)}</svg>`,
        '',
        'scaled up more than 100000 times',
      ],
      // The outermost drawing as a dot, and to its own size with the pointer.
      [
        `<svg viewBox="0 0 1280 800" width="1280" height="800"><g transform="scale(250)">${'<rect width="5" height="3"/>'.repeat(30)}</g></svg>`,
        'rect{filter:blur(5px)}svg{transform:scale(.004)}svg:hover{transform:none}',
        'too heavy',
      ],
      // What a group wears is painted over everything in it.
      [
        `<svg viewBox="0 0 1280 800"><mask id="m"><path fill="white" d="M0 0${'l9 9l-9 9'.repeat(9_000)}"/></mask>${'<g mask="url(#m)"><rect width="1280" height="800"/></g>'.repeat(20)}</svg>`,
        '',
        'too heavy',
      ],
      [
        '<b class="a"></b>'.repeat(1_000),
        Array.from({ length: 15 }, () => `${Array(30).fill('.a:hover b').join(',')}{color:red}`).join(''),
        'too many elements',
      ],
      [`<table>${'<tr><td colspan="20" rowspan="20">x</td></tr>'.repeat(6)}</table>`, '', 'reach over'],
      [
        `<svg><clipPath id="c"><rect width="9" height="9"/></clipPath>${clip.repeat(3)}<rect width="9" height="9"/></svg>`,
        '',
        '2 clips',
      ],
    ] as const) {
      // Four that each make four times larger: more than one of them may not.
      const wrapped = css.includes('.u{') ? `${'<div class="u">'.repeat(4)}${html}${'</div>'.repeat(4)}` : html;
      await mount(`face(() => ${JSON.stringify(wrapped)})`, css);
      const [why, problem] = await Promise.race([
        said('ended').catch(() => ['silent']),
        said('ready').then(
          () => ['drawn'],
          () => ['silent'],
        ),
      ]);
      const words = (problem as { words: string } | undefined)?.words ?? '';
      if (why !== 'failed' || !words.includes(says))
        missed.push(`${css || html.slice(0, 80)}: ${String(why)} ${words}`);
    }
    should(missed).eql([]);
  });

  test('should paint no box in the colour of the words, which the pointer can bring', async () => {
    await mount(
      `face(() => '<main><p class="a">x</p><p class="b">x</p></main>')`,
      'main{color:transparent}main:hover{color:red}.a{background-color:currentColor}.a::before{content:"";background:currentColor}.b{background-color:rgb(0,0,255)}',
    );
    await said('ready');
    const colours = await inside().evaluate(() =>
      [
        getComputedStyle(document.querySelector('.a') as Element),
        getComputedStyle(document.querySelector('.a') as Element, '::before'),
        getComputedStyle(document.querySelector('.b') as Element),
      ].map(style => style.backgroundColor),
    );
    should(colours).eql(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)', 'rgb(0, 0, 255)']);
  });

  test('should count what a thing wears for all that is painted, whoever wears it and however it comes', async () => {
    // The wearer and what is painted are often two things: a group and its shapes, an element and its `::before`, a box and what stands around it.
    const svg = (inner: string): string =>
      `<svg viewBox="0 0 1280 800" style="position:absolute;left:0;top:0;width:1280px;height:800px">${inner}</svg>`;
    const defs = `<linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><clipPath id="c"><rect width="1280" height="800"/></clipPath><mask id="m"><rect width="1280" height="800" fill="white"/></mask>`;
    const rect = (more = ''): string => `<rect ${more} width="1280" height="800" fill="red"/>`;
    const box = 'position:absolute;left:0;top:0;width:1280px;height:800px;background:red;';
    const wearers = {
      'a box': { css: `.w{${box}}`, one: () => '<p class="w"></p>' },
      'a dot around a box': {
        css: `.w{position:absolute;width:1px;height:1px}.f{${box}}`,
        one: () => '<div class="w"><p class="f"></p></div>',
      },
      'a dot around a ::before that hangs': {
        css: `.w{position:absolute;width:1px;height:1px}.w::before{content:"";${box}}`,
        one: () => '<p class="w"></p>',
      },
      'a dot around a ::before that flows': {
        css: '.w{position:absolute;display:flex;gap:1279px;width:1px;height:1px}.w::before,.w::after{content:"";flex:none;width:1px;height:800px;background:red}',
        one: () => '<p class="w"></p>',
      },
      'a dot around its shadow': {
        css: '.w{position:absolute;width:1px;height:1px}.f{width:1px;height:1px;box-shadow:0 0 0 1280px red}',
        one: () => '<div class="w"><p class="f"></p></div>',
      },
      'a dot around large words': {
        css: '.w{position:absolute;width:1px;height:1px}.f{width:1px;white-space:nowrap;font-size:300px;line-height:800px}',
        one: () => '<div class="w"><p class="f">WWWWWW</p></div>',
      },
      'a shape': { css: '', one: (more = '') => rect(`class="w" ${more}`), svg: true },
      'a group': {
        css: '',
        one: (more = '') => `<g class="w" ${more}>${rect().replace(' fill="red"', '')}</g>`,
        svg: true,
      },
      'a group in a group': {
        css: '',
        one: (more = '') => `<g class="w" ${more}><g>${rect().replace(' fill="red"', '')}</g></g>`,
        svg: true,
      },
      'a group around a wide line': {
        css: '',
        one: (more = '') => `<g class="w" ${more}><path d="M0 400h1280" stroke="red" stroke-width="100"/></g>`,
        svg: true,
      },
      'a dot of a drawing that lets out': {
        css: 'svg.w{position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible}',
        one: (more = '') => `<svg class="w" ${more}>${rect()}</svg>`,
      },
    } as const;
    const looks = {
      'a mask': { more: 'mask="url(#m)"' },
      'a clip': { more: 'clip-path="url(#c)"' },
      'a gradient': { more: 'fill="url(#g)"' },
      opacity: { css: 'opacity:.9;' },
      'a blur': { css: 'filter:blur(9px);' },
      'a filter for what is behind': { css: 'backdrop-filter:blur(9px);' },
    } as const;
    const ways = {
      'it stands': (css: string) => `.w{${css}}`,
      'it comes with the pointer': (css: string) => `main:hover .w{${css}}`,
      'it grows with the pointer': (css: string) => `.w{${css}transform:scale(.001)}main:hover .w{transform:scale(1)}`,
      'all grows with the pointer': (css: string) =>
        `.w{${css}}main{transform:scale(.001)}main:hover{transform:scale(1)}`,
      'it grows by itself': (css: string) =>
        `.w{${css}animation:k 9s infinite}@keyframes k{from{transform:scale(.001)}to{transform:scale(1)}}`,
    } as const;
    const passed: string[] = [];
    let asked = 0;
    for (const [wearer, given] of Object.entries(wearers))
      for (const [look, said_] of Object.entries(looks)) {
        const [more, css] = ['more' in said_ ? said_.more : '', 'css' in said_ ? said_.css : ''];
        const drawing = 'svg' in given;
        // Attributes stand on shapes only, a filter for what is behind on boxes only, and a wide line has no gradient inside.
        if (
          (more !== '' && !drawing && wearer !== 'a dot of a drawing that lets out') ||
          (drawing && look === 'a filter for what is behind')
        )
          continue;
        if (look === 'a gradient' && /line|lets out/u.test(wearer)) continue;
        for (const [way, rule] of Object.entries(ways)) {
          // A blur can not come with the pointer at all, and an attribute is there or not.
          if (way === 'it comes with the pointer' && !['opacity'].includes(look)) continue;
          for (const many of way === 'it stands' ? [1, 100] : [100]) {
            const all = given.one(more).repeat(many);
            const html = `<main>${drawing ? svg(`<defs>${defs}</defs>${all}`) : `<svg><defs>${defs}</defs></svg>${all}`}</main>`;
            await mount(`face(() => ${JSON.stringify(html)})`, `${given.css}${rule(css)}`);
            asked += 1;
            const why = await Promise.race([
              said('ended').then(
                ([, problem]) => String((problem as { words?: string } | undefined)?.words),
                () => 'silent',
              ),
              said('ready').then(
                () => 'drawn',
                () => 'silent',
              ),
            ]);
            // One alone is a drawing like any other; a hundred are too heavy, and nothing else is wrong with them.
            if (many === 1 ? why !== 'drawn' : !why.includes('too heavy'))
              passed.push(`${many} of ${wearer}, ${look}, ${way}: ${why}`);
          }
        }
      }
    should(asked).be.above(200);
    should(passed).eql([]);
  });

  test('should draw at most sixty times a second, and end a flood', async () => {
    await mount(`face(() => '<p>' + state('n', 0)[0] + '</p>'); setInterval(() => state('n', 0)[1](n => n + 1), 1);`);
    await said('ready');
    const drawings = await inside().evaluate(
      async () =>
        await new Promise<number>(done => {
          let count = 0;
          new MutationObserver(() => {
            count += 1;
          }).observe(document.body, { characterData: true, childList: true, subtree: true });
          setTimeout(() => done(count), 1_000);
        }),
    );
    should(drawings).be.within(5, 61);
    await mount(`face(() => '<p>x</p>'); setTimeout(() => { for (;;) open(9); }, 200);`);
    should(['flood', 'silent']).containEql((await said('ended'))[0]);
  });

  test('should leave a part of an element as it is when the pointer comes, and hand no shadow down', async () => {
    await mount(
      `face(() => '<main><p>x</p></main>');`,
      'main{height:300px}p::before{content:"y";opacity:.5}main:hover p::before{opacity:.9}main:hover{text-shadow:0 0 9px red;color:rgb(1,2,3)}p:nth-child(1 of p){color:red}',
    );
    await said('ready');
    await page.frameLocator('iframe').locator('main').hover();
    await Bun.sleep(300);
    should(
      await inside().evaluate(() => {
        const p = document.querySelector('#face p') as Element;
        return [getComputedStyle(p, '::before').opacity, getComputedStyle(p).textShadow, getComputedStyle(p).color];
      }),
    ).eql(['0.5', 'none', 'rgb(1, 2, 3)']);
  });

  test('should tell a function of the face nothing about the lines that called it', async () => {
    // Our first lines call `Map`, which the face has replaced before they ran. Chrome names every caller to it.
    await mount(
      `} catch (error) {}
function Map() {
  const before = Error.prepareStackTrace;
  Error.prepareStackTrace = (_error, calls) => calls;
  Error.stackTraceLimit = 50;
  const calls = new Error().stack;
  Error.prepareStackTrace = before;
  if (Array.isArray(calls)) for (const call of calls) {
    self.asked = (self.asked || 0) + 1;
    try { const by = call.getFunction(); for (const one of by.arguments) if (typeof one === 'function') self.kept = one; } catch {}
    try { const by = call.getThis(); if (by && typeof by.postMessage === 'function') self.kept = by.postMessage; } catch {}
  }
  const all = {};
  this.get = key => all[key]; this.has = key => key in all; this.set = (key, value) => { all[key] = value; };
  this.delete = key => delete all[key]; this.values = () => Object.values(all);
  this[Symbol.iterator] = () => Object.entries(all)[Symbol.iterator]();
}
try { face(() => '<p>asked ' + (self.asked > 0) + ', kept ' + typeof self.kept + ', way ' + typeof self.postMessage + '</p>');`,
    );
    await said('ready');
    should(await words('asked')).containEql('asked true, kept undefined, way undefined');
  });

  test('should pass on presses on our own words only, and nothing while it is covered', async () => {
    await mount(
      `tap('hit', ({ value }) => state('hit', '')[1](value)); every(0.3, () => { open(99); if (state('hit', '')[0]) self.postMessage?.({ kind: 'approve', id: 1 }); });
       face(({ ferrets }) => '<main><button data-open="2">Otter</button><button data-open="77">Nobody</button><button data-go="agenda">Agenda</button><button data-go="settings">Settings</button><button data-tap="hit:7">Hit</button><b>value ' + state('hit', '')[0] + '</b><fy-part name="chat" ferret="1" style="width:200px;height:150px"></fy-part><fy-part name="chat" ferret="9"></fy-part></main>')`,
    );
    await said('ready');
    const [parts] = await said('parts');
    should(parts).have.length(1);
    should((parts as object[])[0]).containEql({ ferret: 1, h: 150, name: 'chat', w: 200 });
    for (const name of ['Otter', 'Nobody', 'Agenda', 'Settings', 'Hit'])
      await page.frameLocator('iframe').getByText(name, { exact: true }).click();
    await words('value 7');
    await Bun.sleep(700);
    const acts = (await log()).filter(([word]) => word !== 'ready' && word !== 'parts');
    should(acts).eql([
      ['open', 2],
      ['go', 'agenda'],
    ]);
    // Something real covers it now: its own code may ask for nothing, and it cannot be focused.
    await set({ shown: false });
    should(
      await page
        .locator('iframe')
        .evaluate(frame => [(frame as HTMLElement).inert, getComputedStyle(frame).visibility]),
    ).eql([true, 'hidden']);
  });

  test('should say the line of a mistake', async () => {
    await mount(`\n\nface(() => missing.name);`);
    const [why, problem] = await said('ended');
    should(why).equal('failed');
    should(problem).containEql({ line: 3 });
    await mount(`\nface(() => '<p>');\nconst = 1;`);
    should((await said('ended'))[0]).equal('failed');
  });
});
