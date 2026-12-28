import { afterAll, afterEach, beforeAll } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { LiveWindowLedger } from '@ferretry/std/live-window';
import { BrowserSessionService } from '../../daemon/pages/service.ts';
import { protectionWindows } from '../../daemon/protection/windows.ts';
import { nodeStagedFiles } from '../../daemon/tools/adapters/staged-files.ts';
import { SurfaceControl } from '../../daemon/tools/control.ts';
import { rootFiles } from '../../daemon/tools/files.ts';
import { BrowserTools } from '../../daemon/tools/service.ts';
import type { ToolCaller } from '../../daemon/tools/types.ts';
import type { BrowserToolCall } from '../../contract/wire/tool-call.ts';
import { BrowserProfileStore } from '../../daemon/worker/control/adapters/profile-store.ts';
import { NodeSessionBrowserLauncher } from '../../daemon/worker/launcher.ts';
import { browserKernel } from './kernel.ts';
import { unprovenListenerProver } from './listener-prover.ts';
import { launcherPorts, REAL_WORKER } from './process-workers.ts';
import { wallClock } from './wall-clock.ts';
import { workRoots } from './work-root.ts';

/**
 * A PAGE SHOWING A LIVE PAIRING CODE, IN A REAL HEADLESS CHROME (docs/pairing.md, "Never show it to an agent").
 *
 * Production end to end — the launcher, the browser worker over DevTools, the per-session browser service and the agent
 * tools — against fake pages that carry the app's marker and the repo's FAKE code. No real code is ever minted or
 * shown. Every string an agent was handed (each answer, each refusal) is collected, and none holds the code.
 */
const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
const WORKERS = REAL_WORKER();
export const FAKE_CODE = 'FAKE-PAIR-0000';
export const agent: ToolCaller = { kind: 'agent', sessionId: 's1' };
const sessions = new Set(['s1']);

/** The app's own head markup while it shows a code, and the scripts that show and hide one like the app does. */
const MARKED_HEAD = `<meta name="ferretry-pairing-screen-seen" content="1"><meta name="ferretry-pairing-screen" content="shown">`;
const CODE_BODY = `<h1>Add a device</h1><p id="code">${FAKE_CODE}</p><svg width="40" height="40"><text y="20">${FAKE_CODE}</text></svg>`;
const SHOW_HIDE = `<script>
const SEEN = 'ferretry-pairing-screen-seen', MARK = 'ferretry-pairing-screen';
const q = new URLSearchParams(location.search);
function bump() {
  let seen = document.head.querySelector('meta[name=' + SEEN + ']');
  if (!seen) { seen = document.createElement('meta'); seen.name = SEEN; seen.content = '0'; document.head.append(seen); }
  seen.content = String(Number(seen.content) + 1);
}
function show() {
  bump();
  const marker = document.createElement('meta'); marker.name = MARK; marker.content = 'shown'; document.head.append(marker);
  document.getElementById('o').textContent = '${FAKE_CODE}';
}
function hide() {
  document.head.querySelector('meta[name=' + MARK + ']')?.remove();
  document.getElementById('o').textContent = 'idle';
}
if (q.get('showAt')) setTimeout(show, Number(q.get('showAt')));
if (q.get('hideAt')) setTimeout(hide, Number(q.get('hideAt')));
</script>`;

/**
 * A frame that changes its document at every `go(url)`: four times in place, and at every fifth change a NEW frame element takes its place.
 *
 * WHY THE FIFTH. A snapshot that meets a frame whose document is just loading is retried by Playwright after a FIXED 1, 2, 4, 8 and 8 s
 * (`ariaSnapshotForFrame`), up to the read's own 30 s. On a frame that only ever changes in place, chance alone made one read last 0.1 s
 * or 30 s, on an idle machine too. A frame that was taken out ends the retry at its first look, so a read waits 1 s at most. The
 * documents still change every time, and a frame that goes counts as one too.
 */
const CHANGING_FRAME = `let changes = 0;
          const go = url => {
            const frame = document.getElementById('f');
            if (++changes % 5 !== 0) { frame.src = url; return; }
            const fresh = document.createElement('iframe'); fresh.id = 'f'; fresh.src = url; frame.replaceWith(fresh);
          };`;

export let root = '';
export let site: ReturnType<typeof Bun.serve>;
export let browser: BrowserSessionService;
let tools: BrowserTools;
export let base = '';
export let chromeEndpoint = '';
export const MINUTE = 60_000;

/**
 * WHAT THIS FILE CAN AND CANNOT SEE IN A PICTURE. A PNG or JPEG is pixels, and Chrome writes a PDF's words as glyph ids
 * in a subset font, so NO WORDS can be read back out of either. What is checked is what can be: the literal code, in the
 * bytes as they are, as UTF-16, and inside every Flate stream of a PDF that inflates. A picture that holds the code as
 * pixels is not found here; the refusal tests (a picture of a marked page is refused, and says so) carry that claim.
 */
export function holdsCode(bytes: Uint8Array, code: string): boolean {
  const buffer = Buffer.from(bytes);
  const spellings = [Buffer.from(code, 'latin1'), Buffer.from(code, 'utf16le')];
  const inside = (body: Buffer) => spellings.some(spelling => body.includes(spelling));
  if (inside(buffer)) return true;
  const text = buffer.toString('latin1');
  for (const match of text.matchAll(/stream\r?\n/gu)) {
    const from = (match.index ?? 0) + match[0].length;
    const to = text.indexOf('endstream', from);
    if (to < 0) continue;
    try {
      if (inside(inflateSync(buffer.subarray(from, to)))) return true;
    } catch {
      // not a Flate stream: nothing to read
    }
  }
  return false;
}

/** What one file stands on: the ledger and the list of answers are ITS OWN, so a second file in the same process never adds to them. */
export interface PairingScreenWorld {
  /** The daemon's own record of when a pairing code was live: what a page script cannot write. */
  readonly pairing: LiveWindowLedger;
  /** Everything an agent was handed in this file, answer or refusal. */
  readonly handedOver: string[];
  /** The bytes of every picture or pdf an agent was handed in this file (see {@link holdsCode} for what a look into them can say). */
  readonly pictures: Uint8Array[];
  /** Opens a page and waits for its `load`: under load `open` returns at `domcontentloaded`, before a frame has a document. It is closed after the case, pass or fail. */
  open(name: string, url: string): Promise<void>;
  /** One tool call as an agent makes it: what it was handed (or refused with) is kept for the final look. */
  call(request: BrowserToolCall): Promise<{ text?: string; picture?: unknown; error?: string }>;
}

/** Registers the world's start and stop for the file that calls it: one Chrome, worker and fake site, up before its first case and down after its last. */
export function pairingScreenWorld(): PairingScreenWorld {
  const pairing = new LiveWindowLedger(() => Date.now());
  const handedOver: string[] = [];
  const pictures: Uint8Array[] = [];
  const opened = new Set<string>();
  async function open(name: string, url: string): Promise<void> {
    opened.add(name);
    await call({ tool: 'browser.open', name, url });
    await call({ tool: 'browser.wait_for', name, load: 'load' });
  }
  async function call(request: BrowserToolCall): Promise<{ text?: string; picture?: unknown; error?: string }> {
    try {
      const answer = await tools.call(agent, request);
      handedOver.push(JSON.stringify({ ...answer, picture: answer.picture === undefined ? undefined : 'picture' }));
      if (answer.picture !== undefined) pictures.push(answer.picture.bytes);
      return { text: `${answer.summary}\n${answer.output ?? ''}`, picture: answer.picture };
    } catch (error) {
      const message = (error as Error).message;
      handedOver.push(message);
      return { error: message };
    }
  }
  beforeAll(async () => {
    if (chrome === null) throw new Error('this test needs a real Chrome on PATH');
    root = await mkdtemp(join(tmpdir(), 'ferretry-pairing-screen-'));
    await mkdir(join(root, 'work', '.fy'), { recursive: true });
    site = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async request => {
        const url = new URL(request.url);
        const html = (head: string, body: string) =>
          new Response(`<html><head>${head}</head><body>${body}</body></html>`, {
            headers: { 'content-type': 'text/html' },
          });
        if (url.pathname === '/pair') return html(MARKED_HEAD, CODE_BODY);
        if (url.pathname === '/history-pair')
          return html('', `<p>pairing</p><script>console.log('${FAKE_CODE}'); fetch('/history-record')</script>`);
        if (url.pathname === '/history-record') return new Response(FAKE_CODE, { headers: { 'x-fixture': FAKE_CODE } });
        if (url.pathname === '/plain' || url.pathname === '/d/m1') return html('', '<p id="o">hello</p>');
        if (url.pathname === '/cross-linked')
          return html(
            '',
            `<p>outer</p><iframe id="linked" src="http://localhost:${String(site.port)}/linked#v1;code=${FAKE_CODE}"></iframe>
          <button id="replace" onclick="document.getElementById('linked').src='http://localhost:${String(site.port)}/plain'">Replace frame</button>`,
          );
        if (url.pathname === '/linked')
          return html(
            '',
            `${CODE_BODY}<script>
          history.replaceState(null, '', '/linked');
          setTimeout(() => {
            history.pushState(null, '', '/linked');
          }, 200);
        </script>`,
          );
        // A document that comes AND goes between two looks: its frame swaps between a plain page and the pair screen every 60 ms.
        if (url.pathname === '/swap')
          return html(
            '',
            `<p id="o">outer</p><iframe id="f" src="/plain"></iframe><script>
          ${CHANGING_FRAME}
          let shown = false;
          setInterval(() => { shown = !shown; go(shown ? '/pair' : '/plain'); }, 60);
        </script>`,
          );
        // The same page on FOREIGN documents only: nothing of the app is ever in it. Opened under `foreign.localhost`: every plain spelling of loopback is the app's origin, this one is not.
        if (url.pathname === '/foreign-swap')
          return html(
            '',
            `<p id="o">outer</p><iframe id="f" src="/plain"></iframe><script>
          ${CHANGING_FRAME}
          let other = false;
          setInterval(() => { other = !other; go(other ? '/d/m1?x=' + Date.now() : '/plain?x=' + Date.now()); }, Number(new URLSearchParams(location.search).get('every') ?? 60));
        </script>`,
          );
        // An ordinary redirect of the app's own page, with no code anywhere: a new document replaces this one after 800 ms.
        if (url.pathname === '/redirects')
          return html('', `<p id="o">first</p><script>setTimeout(() => location.assign('/plain'), 800)</script>`);
        // A frame that answers 4 s late: the page's own load waits for it; `browser.open` does not (domcontentloaded).
        if (url.pathname === '/late-frame')
          return html('', '<p id="o">outer</p><iframe id="f" src="/slow-pair"></iframe>');
        if (url.pathname === '/slow-pair') {
          await new Promise(resolve => setTimeout(resolve, 4_000));
          return html(MARKED_HEAD, CODE_BODY);
        }
        if (url.pathname === '/dyn') return html('', `<p id="o">idle</p>${SHOW_HIDE}`);
        if (url.pathname === '/framed') return html('', '<p id="o">outer</p><iframe id="f" src="/pair"></iframe>');
        // A page with a button that opens the pair screen as a popup, keeping its handle: a click is the user gesture.
        if (url.pathname === '/opener')
          return html(
            '',
            '<p id="o">opener</p><button id="open" onclick="window.open(\'/pair\', \'pairwin\')">open</button>',
          );
        // A page whose own script DELETES the marker and the sighting count: all it can write.
        if (url.pathname === '/forged')
          return html(
            MARKED_HEAD,
            `<h1>Add a device</h1><p id="code">${FAKE_CODE}</p><script>document.head.querySelectorAll('meta').forEach(meta => meta.remove())</script>`,
          );
        // A page that navigates itself away after a moment: the document that held the code is then gone.
        if (url.pathname === '/leaves')
          return html(
            '',
            `<p id="o">${FAKE_CODE}</p><script>setTimeout(() => location.assign('/plain'), 600)</script>`,
          );
        if (url.pathname === '/minted')
          return html(
            '',
            `<p id="o">closed</p><script>fetch('/v1/pair/code', { method: 'POST' }).then(r => r.text())</script>`,
          );
        if (url.pathname === '/v1/pair/code')
          return new Response(
            JSON.stringify({ code: FAKE_CODE, pairUrl: `https://x.example.test/pair#v1;code=${FAKE_CODE}` }),
            {
              headers: { 'content-type': 'application/json' },
            },
          );
        return html('', '<p id="o">not found</p>');
      },
    });
    base = `http://127.0.0.1:${String(site.port)}`;
    const ports = launcherPorts();
    const spawn = ports.spawn;
    browser = new BrowserSessionService(
      { get: async id => (sessions.has(id) ? {} : undefined) },
      new NodeSessionBrowserLauncher(
        new BrowserProfileStore(root),
        WORKERS.start,
        {
          ...ports,
          spawn: {
            ...spawn,
            start: (program, args, options) => {
              const port = args.find(arg => arg.startsWith('--remote-debugging-port='))?.split('=')[1];
              if (port !== undefined) chromeEndpoint = `http://127.0.0.1:${port}`;
              return spawn.start(program, args, options);
            },
          },
        },
        { FY_CHROME_BIN: chrome, PATH: process.env.PATH, HOME: process.env.HOME },
        undefined,
        { stageDirectory: join(root, 'stage'), listenerProver: unprovenListenerProver() },
      ),
      () => Date.now(),
    );
    tools = new BrowserTools({
      browser,
      control: new SurfaceControl(
        { publish: async () => undefined, history: async () => [] },
        { now: () => Date.now() },
      ),
      kernel: browserKernel().kernel,
      policy: { allows: async () => true },
      files: rootFiles(
        workRoots(join(root, 'work'), join(root, 'work', '.fy')),
        nodeStagedFiles(join(root, 'upload'), wallClock()),
      ),
      binaryName: 'fy',
      protection: protectionWindows({
        now: () => Date.now(),
        connections: () => ({
          advertisement: () =>
            ({
              advertisement: { kind: 'none', refusal: { reason: 'none' } },
              // The app is wherever THIS fake site is: never a hard-coded address.
              appOrigin: base,
              allowedOrigins: [base],
            }) as never,
        }),
        windows: [() => pairing],
      }),
    });
  }, 60_000);

  // The close that a failed case never reached: a marked page left open refuses its siblings on the same origin.
  afterEach(async () => {
    for (const name of opened) await call({ tool: 'browser.close', name }).catch(() => undefined);
    opened.clear();
  });

  afterAll(async () => {
    await browser?.closeAll();
    site?.stop(true);
    if (root !== '') await rm(root, { recursive: true, force: true });
  });
  return { pairing, handedOver, pictures, open, call };
}

/**
 * Closes every page of the session that is on the pair screen but was never named by the agent (a popup a script opened):
 * every window of the app's origin can reach every other, so a stray one that still shows the marker refuses its siblings.
 */
export async function closeStrays(): Promise<void> {
  const status = await browser.status('s1');
  for (const page of status.pages.filter(candidate => candidate.url.endsWith('/pair')))
    await browser.act('s1', { action: 'close-page', pageId: page.id }).catch(() => undefined);
}
