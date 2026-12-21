import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import type { BrowsersApi } from '../../../contract/port.ts';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { SealedGate } from '../../../daemon/sealed/gate.ts';
import { SealedPages } from '../../../daemon/sealed/page-guards.ts';
import { secureCopyReach } from '../../../daemon/sealed/reach.ts';
import { nodeStagedFiles } from '../../../daemon/tools/adapters/staged-files.ts';
import { SurfaceControl } from '../../../daemon/tools/control.ts';
import { rootFiles } from '../../../daemon/tools/files.ts';
import { BrowserToolError, BrowserTools } from '../../../daemon/tools/service.ts';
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
 * `window.origin` is filed under its REAL origin (top document) or refused (a sandboxed frame, whose origin is opaque).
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

describe('a page that overwrites window.origin', () => {
  it('should be filed under its real origin, and a sandboxed frame of it refused, for an element copy', async () => {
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

    should(top).match({ ok: true, origin: base, frameOrigin: base });
    should(framed).match({ ok: true, origin: base, frameOrigin: 'null' });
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
