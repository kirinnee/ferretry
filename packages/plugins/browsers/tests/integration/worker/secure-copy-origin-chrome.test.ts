import { SESSION as VAULT_SESSION } from '../../../../../core/vault/tests/unit/daemon/inputs/grant-fixtures.ts';
import { chromium } from 'playwright-core';
import { world as vaultWorld, OWNER, PASTE_RAISE } from '../../../../../core/vault/tests/unit/daemon/inputs/world.ts';
import { copyPageOf } from '../../../daemon/worker/adapters/copy-page.ts';
import { readCopyElement } from '../../../daemon/worker/copy-read.ts';
import type { BrowserCopyRead } from '../../../daemon/pages/copy-contracts.ts';
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import type { BrowserCopyAnswer, BrowsersApi } from '../../../contract/port.ts';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { SealedGate } from '../../../daemon/sealed/gate.ts';
import { SealedPages } from '../../../daemon/sealed/page-guards.ts';
import { secureCopyReach } from '../../../daemon/sealed/reach.ts';
import { nodeStagedFiles } from '../../../daemon/tools/adapters/staged-files.ts';
import { SurfaceControl } from '../../../daemon/tools/control.ts';
import { rootFiles } from '../../../daemon/tools/files.ts';
import { BrowserTools } from '../../../daemon/tools/service.ts';
import type { ToolCaller } from '../../../daemon/tools/types.ts';
import { BrowserProfileStore } from '../../../daemon/worker/control/adapters/profile-store.ts';
import { NodeSessionBrowserLauncher } from '../../../daemon/worker/launcher.ts';
import { browserKernel } from '../../support/kernel.ts';
import { quietProtection } from '../../support/no-pairing-screen.ts';
import { launcherPorts, REAL_WORKER } from '../../support/process-workers.ts';
import { unprovenListenerProver } from '../../support/listener-prover.ts';
import { workRoots } from '../../support/work-root.ts';

/**
 * A PAGE CANNOT CHOOSE THE ORIGIN A COPY IS FILED UNDER, IN A REAL HEADLESS CHROME.
 *
 * `self.origin` / `window.origin` is `[Replaceable]`: any page script (a sandboxed one too) overwrites it, so reading it from
 * the page lets a page claim `https://github.com`. The worker reads the origin from the browser's own frame tree instead and
 * requires it to equal the origin of the frame's address. This file proves it over a real Chrome: a page that overwrites
 * `window.origin` is refused, as is a sandboxed frame with an opaque origin, before a save can write anything.
 * The fakes of the unit tests return whatever origin they are given, so only this can catch it.
 */

const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
const WORKERS = REAL_WORKER();
const SESSION = 's1';
const VALUE = 'FAKE-ORIGIN-3c9e17';
const LIE = 'https://github.com';
const agent: ToolCaller = { kind: 'agent', sessionId: SESSION };

let root = '';
let site: ReturnType<typeof Bun.serve>;
let browser: BrowserSessionService;
let tools: BrowserTools;
let reach: BrowsersApi['copy'];
let base = '';

const SPOOF = `<script>try{window.origin=${JSON.stringify(LIE)}}catch(e){}</script>`;
const PAGES: Record<string, string> = {
  '/spoof': `<html><body>${SPOOF}<p id="k">${VALUE}</p>
<button id="copy" onclick="navigator.clipboard.writeText(document.getElementById('k').textContent)">Copy</button>
<iframe id="box" sandbox="allow-scripts" src="/inner"></iframe></body></html>`,
  '/plain': `<html><body><p id="k">${VALUE}</p><iframe src="/child"></iframe></body></html>`,
  '/child': `<html><body><p id="in">${VALUE}</p></body></html>`,
  '/next': `<html><body><p id="in">OTHER-DOCUMENT</p></body></html>`,
  '/inner': `<html><body>${SPOOF}<p id="in">${VALUE}</p></body></html>`,
};

beforeAll(async () => {
  if (chrome === null) throw new Error('this test needs a real Chrome on PATH');
  root = await mkdtemp(join(tmpdir(), 'ferretry-copy-origin-chrome-'));
  await mkdir(join(root, 'work', '.fy'), { recursive: true });
  site = Bun.serve({
    port: 0,
    hostname: '0.0.0.0',
    fetch: request => {
      const body = PAGES[new URL(request.url).pathname];
      return body === undefined
        ? new Response('not found', { status: 404 })
        : new Response(body, { headers: { 'content-type': 'text/html' } });
    },
  });
  base = `http://127.0.0.1:${String(site.port)}`;
  browser = new BrowserSessionService(
    { get: async id => (id === SESSION ? {} : undefined) },
    new NodeSessionBrowserLauncher(
      new BrowserProfileStore(root),
      WORKERS.start,
      launcherPorts(),
      { FY_CHROME_BIN: chrome, PATH: process.env.PATH, HOME: process.env.HOME },
      undefined,
      { stageDirectory: join(root, 'stage'), listenerProver: unprovenListenerProver() },
    ),
    () => Date.now(),
  );
  const sealed = new SealedPages();
  const gate = new SealedGate({ sealed, mask: async text => text });
  const control = new SurfaceControl(
    {
      publish: async () => undefined,
      history: async () => [],
    },
    { now: () => Date.now() },
  );
  tools = new BrowserTools({
    browser,
    control,
    kernel: browserKernel().kernel as never,
    policy: { allows: async () => true },
    files: rootFiles(
      workRoots(join(root, 'work'), join(root, 'work', '.fy')),
      nodeStagedFiles(join(root, 'upload'), { now: () => Date.now() } as never),
    ),
    binaryName: 'fy',
    sealed: gate,
    protection: quietProtection(),
  });
  reach = secureCopyReach({ tools, pages: browser, gate });
}, 90_000);

afterAll(async () => {
  await browser?.closeAll();
  site?.stop(true);
  if (root !== '') await rm(root, { recursive: true, force: true });
});

const NOTHING = { seal: () => undefined };

/** Drive the actual Vault save request after capture. A refused capture cannot make a live copy or write a secret. */
async function save(read: BrowserCopyRead | BrowserCopyAnswer) {
  const w = vaultWorld({ withSealed: true, facts: { kind: 'secret', name: 'TOKEN', exists: false } });
  if (read.ok) w.copy({ from: { kind: 'browser', origin: read.frameOrigin } }, read.value);
  const outcome = await (async () => {
    await w.service.raise(VAULT_SESSION, { ...PASTE_RAISE, target: { kind: 'secret', key: 'TOKEN' } });
    const request = await w.pending();
    await w.service.deliver(VAULT_SESSION, request.id, w.send(request, { sealed: true }), OWNER);
  })().then(
    () => 'saved',
    () => 'refused',
  );
  return { w, outcome };
}
async function refusesSave(read: BrowserCopyRead | BrowserCopyAnswer): Promise<void> {
  const { w, outcome } = await save(read);
  should(outcome).equal('refused');
  should(w.writes).eql([]);
  should(w.stores).eql([]);
}

describe('a page that overwrites window.origin', () => {
  it('should refuse the SAVE path for a spoofed top document and an opaque sandboxed frame', async () => {
    await tools.call(agent, { tool: 'browser.open', name: 'spoof', url: `${base}/spoof` });
    const copy = reach?.copyRead;
    if (copy === undefined) throw new Error('no copy reach');

    const top = await copy(SESSION as never, 'spoof', { kind: 'selector', selector: '#k' }, 'text', undefined, NOTHING);
    const framed = await copy(
      SESSION as never,
      'spoof',
      { kind: 'selector', selector: 'iframe >> internal:control=enter-frame >> #in' },
      'text',
      undefined,
      NOTHING,
    );

    should(top).match({ ok: false, reason: 'changed' });
    should(framed).match({ ok: false, reason: 'changed' });
    await refusesSave(top);
    await refusesSave(framed);
    await tools.call(agent, { tool: 'browser.close', name: 'spoof' });
  }, 60_000);

  it('should be filed under its real origin for a clipboard capture', async () => {
    await tools.call(agent, { tool: 'browser.open', name: 'spoof', url: `${base}/spoof` });
    await tools.call(agent, { tool: 'browser.click', name: 'spoof', selector: '#copy' });

    const read = await reach?.clipboardRead(SESSION as never, 'spoof', NOTHING);

    should(read).match({ ok: true, origin: base, frameOrigin: base });
    should((read as { origin?: string }).origin).not.equal(LIE);
    await tools.call(agent, { tool: 'browser.close', name: 'spoof' });
  }, 60_000);
});

it('should save an ordinary capture, and refuse a child that navigates between the value and document reads', async () => {
  const chromeBrowser = await chromium.launch({
    executablePath: chrome ?? '',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = await chromeBrowser.newPage();
    await page.goto(base + '/plain');
    const session = await page.context().newCDPSession(page);
    const frame = page.frames().find(each => each !== page.mainFrame());
    if (frame === undefined) throw new Error('no child frame');
    let navigate = false;
    const cdp = {
      send: async (method: string, params: Readonly<Record<string, unknown>>) => {
        const answer = await (session as { send(m: string, p: unknown): Promise<unknown> }).send(method, params);
        if (method === 'Runtime.callFunctionOn' && navigate) {
          navigate = false;
          await frame.goto(base + '/child');
        }
        return answer;
      },
    };
    const subject = copyPageOf(page, async () => cdp);
    const mainDocument = async () => ({ navigationId: 'unchanged-main-document' });
    const target = { kind: 'selector', selector: 'iframe >> internal:control=enter-frame >> #in' } as const;
    const ordinary = await readCopyElement(subject, mainDocument, target, 'text');
    should(ordinary).match({ ok: true, frameOrigin: base });
    const saved = await save(ordinary);
    should(saved.outcome).equal('saved');
    should(saved.w.writes.map(write => write.values)).eql([[VALUE]]);
    navigate = true;
    const changed = await readCopyElement(subject, mainDocument, target, 'text');
    should(changed).eql({ ok: false, reason: 'changed' });
    await refusesSave(changed);
    should(frame.url()).equal(base + '/child');
  } finally {
    await chromeBrowser.close();
  }
}, 60_000);

it('should refuse a node the browser describes without a usable backend node id', async () => {
  const chromeBrowser = await chromium.launch({
    executablePath: chrome ?? '',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = await chromeBrowser.newPage();
    await page.goto(base + '/plain');
    const session = await page.context().newCDPSession(page);
    const cdp = {
      send: async (method: string, params: Readonly<Record<string, unknown>>) =>
        await (session as { send(m: string, p: unknown): Promise<unknown> }).send(method, params),
    };
    const subject = copyPageOf(page, async () => cdp);
    const handle = await subject.locator('#k').elementHandle({ timeout: 5_000 });
    if (handle === null) throw new Error('no element handle');
    const frame = await handle.ownerFrame();
    if (frame === null) throw new Error('no owner frame');
    should(typeof (await handle.identity(frame))?.backendNodeId).equal('number');

    // Playwright's own DevTools session for this node: answer `DOM.describeNode` as a browser that cannot name the node.
    const raw = await page.locator('#k').elementHandle();
    if (raw === null) throw new Error('no raw handle');
    const connection = (raw as unknown as { _connection: { toImpl(object: unknown): unknown } })._connection;
    const impl = connection.toImpl(raw) as {
      _page: {
        delegate: { _sessionForHandle(object: unknown): { _client: { send: (...args: unknown[]) => unknown } } };
      };
    };
    const client = impl._page.delegate._sessionForHandle(impl)._client;
    const send = client.send;
    client.send = async function (this: unknown, method: unknown, params: unknown) {
      const answer = (await send.call(this, method, params)) as { node?: Record<string, unknown> };
      return method === 'DOM.describeNode' ? { ...answer, node: { ...answer.node, backendNodeId: 0 } } : answer;
    };
    try {
      should(await handle.identity(frame)).equal(undefined);
    } finally {
      client.send = send;
    }
    should(typeof (await handle.identity(frame))?.backendNodeId).equal('number');
  } finally {
    await chromeBrowser.close();
  }
}, 60_000);
