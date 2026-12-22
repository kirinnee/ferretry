import { afterAll, beforeAll } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserScreencastFrame } from '../../contract/wire/browser.ts';
import should from 'should';
import { BrowserProfileStore } from '../../daemon/worker/control/adapters/profile-store.ts';
import { NodeSessionBrowserLauncher } from '../../daemon/worker/launcher.ts';
import { BrowserSessionService } from '../../daemon/pages/service.ts';
import { nodeStagedFiles } from '../../daemon/tools/adapters/staged-files.ts';
import { forgetsClosedPages, SurfaceControl } from '../../daemon/tools/control.ts';
import { rootFiles } from '../../daemon/tools/files.ts';
import { BrowserToolError as AgentToolError, BrowserTools as AgentToolService } from '../../daemon/tools/service.ts';
import type { ToolCaller as AgentToolCaller } from '../../daemon/tools/types.ts';
import { browserKernel } from './kernel.ts';
import { launcherPorts, REAL_WORKER } from './process-workers.ts';
import { wallClock } from './wall-clock.ts';
import { workRoots } from './work-root.ts';
import { waitFor } from './wait-for.ts';
import { unprovenListenerProver } from './listener-prover.ts';

/**
 * THE MACHINE'S AGENT BROWSER'S WORLD, AGAINST A REAL HEADLESS CHROME.
 *
 * Everything here is production — the launcher, the browser worker over CDP, the per-session browser
 * service and the agent tools on top of it — and Chrome is the real one the int tier already runs
 * (`google-chrome` or `chromium` on PATH). Three test files stand on it (the browser's tools, a page's dialogs, the
 * pointer and keys), each with its own world, so each runs in its own time.
 */

const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
const WORKERS = REAL_WORKER();

/** A page with one thing for each pointer-and-keys tool to do, each writing what it saw into a log. */
const POINTER_PAGE = `<html><body style="margin:0;min-height:3200px">
<div id="hov" style="position:absolute;left:20px;top:20px;width:120px;height:40px;background:#ddd"
  onmouseover="document.getElementById('log').textContent+='hover;'">hover me</div>
<div id="src" draggable="true" style="position:absolute;left:20px;top:80px;width:80px;height:40px;background:#9cf"
  ondragstart="event.dataTransfer.setData('text','x')">drag me</div>
<div id="dst" style="position:absolute;left:200px;top:80px;width:120px;height:40px;background:#fc9"
  ondragover="event.preventDefault()" ondrop="event.preventDefault();document.getElementById('log').textContent+='dropped;'">drop here</div>
<div id="pad" style="position:absolute;left:20px;top:140px;width:400px;height:60px;background:#cfc"
  onmousedown="window.dragging=true;document.getElementById('log').textContent+='down;'"
  onmousemove="if(window.dragging)window.moved=(window.moved||0)+1"
  onmouseup="document.getElementById('log').textContent+='up:'+(window.moved>1?'moved':'still')+';';window.dragging=false"
  onwheel="document.getElementById('log').textContent+='wheel:'+Math.sign(event.deltaY)+';'">pad</div>
<input id="k" style="position:absolute;left:20px;top:220px" onkeydown="if(!['Control','Shift','Alt','Meta'].includes(event.key))document.getElementById('log').textContent+='key:'+event.key+(event.ctrlKey?'+ctrl':'')+';'">
<select id="s" style="position:absolute;left:20px;top:260px" onchange="document.getElementById('log').textContent+='picked:'+this.value+';'">
  <option value="">choose</option><option value="uk">United Kingdom</option><option value="us">United States</option></select>
<input id="cb" type="checkbox" style="position:absolute;left:20px;top:300px" onchange="document.getElementById('log').textContent+='checked:'+this.checked+';'">
<input id="fn" style="position:absolute;left:20px;top:340px">
<input id="pw" type="password" style="position:absolute;left:20px;top:380px">
<p id="log" style="position:absolute;left:20px;top:420px"></p>
<p id="end" style="position:absolute;left:20px;top:2800px">The end of the page</p>
<script>addEventListener('scroll',()=>{if(scrollY>100)document.getElementById('log').textContent+='scrolled;'})</script>
</body></html>`;

/** What one world holds once it has started: its own Chrome, worker, profile folder and site. */
export interface World {
  root: string;
  site: ReturnType<typeof Bun.serve>;
  browser: BrowserSessionService;
  tools: AgentToolService;
  base: string;
  /** The surface events this run journaled, oldest first. */
  journaled: { readonly type: string; readonly data: unknown }[];
  control: SurfaceControl;
  /** How many times the slow page was asked for: the act that asks is in Chrome, mid-flight. */
  slowRequests: number;
}

const newWorld = (): World => ({
  root: '',
  site: undefined as unknown as ReturnType<typeof Bun.serve>,
  browser: undefined as unknown as BrowserSessionService,
  tools: undefined as unknown as AgentToolService,
  base: '',
  journaled: [],
  control: undefined as unknown as SurfaceControl,
  slowRequests: 0,
});

export const agent = (sessionId: string): AgentToolCaller => ({ kind: 'agent', sessionId });

/** The cookie a page's own server saw, read back out of the page's text. */
export async function cookieSeenBy(w: World, sessionId: string, page: string): Promise<string> {
  await w.browser.actOnPage(sessionId, page, { action: 'navigate', url: `${w.base}/read` });
  const read = await w.browser.actOnPage(sessionId, page, { action: 'read', selector: '#c' });
  return 'result' in read && 'text' in read.result ? String(read.result.text) : '';
}

/** The ref a snapshot line gives the first element whose line contains `text`. */
export async function refOf(w: World, session: string, name: string, text: string): Promise<string> {
  const found = await w.tools.call(agent(session), { tool: 'browser.read', name, mode: 'snapshot', find: text });
  const ref = /\[ref=([a-z0-9]+)\]/u.exec(found.output ?? '')?.[1];
  if (ref === undefined) throw new Error(`no ref for ${text} in: ${found.output ?? ''}`);
  return ref;
}

async function start(w: World, sessions: ReadonlySet<string>): Promise<void> {
  if (chrome === null) throw new Error('this test needs a real Chrome on PATH');
  w.root = await mkdtemp(join(tmpdir(), 'ferretry-agent-browser-'));
  await mkdir(join(w.root, 'work'), { recursive: true });
  await mkdir(join(w.root, 'work', '.fy'), { recursive: true });
  w.site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: request => {
      const url = new URL(request.url);
      const page = (body: string) =>
        new Response(`<html><body><input id="q"><p id="c">${body}</p></body></html>`, {
          headers: {
            'content-type': 'text/html',
            ...(url.pathname === '/set' ? { 'set-cookie': `who=${url.searchParams.get('v') ?? ''}; Path=/` } : {}),
          },
        });
      if (url.pathname === '/upload')
        return new Response(
          '<html><body><input id="f" type="file" multiple>' +
            '<button id="pick" onclick="document.getElementById(\'hidden\').click()">Choose</button>' +
            '<input id="hidden" type="file" style="display:none">' +
            '<div id="zone" style="width:200px;height:100px;background:#ccc">drop here</div><p id="r">none</p>' +
            '<script>' +
            "const show=(files)=>{document.getElementById('r').textContent=[...files].map(f=>f.name+':'+f.size).join(',')};" +
            "document.getElementById('f').onchange=e=>show(e.target.files);" +
            "document.getElementById('hidden').onchange=e=>show(e.target.files);" +
            "const z=document.getElementById('zone');" +
            "z.addEventListener('dragover',e=>e.preventDefault());" +
            "z.addEventListener('drop',e=>{e.preventDefault();show(e.dataTransfer.files)});" +
            '</script></body></html>',
          { headers: { 'content-type': 'text/html' } },
        );
      if (url.pathname === '/downloads')
        return new Response(
          '<html><body><a id="dl" href="/data.csv" download>Export</a><h1>Report</h1></body></html>',
          {
            headers: { 'content-type': 'text/html' },
          },
        );
      if (url.pathname === '/data.csv')
        return new Response('a,b\n1,2\n', {
          headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="data.csv"' },
        });
      if (url.pathname === '/pointer') return new Response(POINTER_PAGE, { headers: { 'content-type': 'text/html' } });
      if (url.pathname === '/script')
        return new Response(
          '<html><body><p id="o">hello</p><script>window.appSecret = "page-only"; JSON.stringify = () => "tampered";</script></body></html>',
          { headers: { 'content-type': 'text/html' } },
        );
      if (url.pathname === '/form')
        return new Response(
          '<html><body><label>Name <input id="n"></label>' +
            "<button onclick=\"document.getElementById('o').textContent='clicked:'+document.getElementById('n').value\">Go</button>" +
            '<p id="o">idle</p></body></html>',
          { headers: { 'content-type': 'text/html' } },
        );
      if (url.pathname === '/lifecycle')
        return new Response(
          "<html><body><button id=\"ask\" onclick=\"console.log('logged-by-page');fetch('/ping?token=abc');" +
            "document.getElementById('o').textContent='answer:'+prompt('Name?')\">Ask</button>" +
            '<a id="pop" target="_blank" href="/read">popup</a><p id="o">idle</p>' +
            "<script>setTimeout(()=>document.body.append('late-text'),300)</script></body></html>",
          { headers: { 'content-type': 'text/html' } },
        );
      if (url.pathname === '/slow') {
        w.slowRequests += 1;
        return Bun.sleep(500).then(
          () =>
            new Response('<html><body><p id="c">slow page</p></body></html>', {
              headers: { 'content-type': 'text/html' },
            }),
        );
      }
      if (url.pathname === '/ping')
        return new Response('pong', { headers: { 'x-api-key': 'k', 'content-type': 'text/plain' } });
      return page(url.pathname === '/set' ? 'set' : `cookie:${request.headers.get('cookie') ?? ''}`);
    },
  });
  w.base = `http://127.0.0.1:${String(w.site.port)}`;
  w.control = new SurfaceControl(
    {
      publish: async (_sessionId, type, data) => {
        w.journaled.push({ type, data });
      },
      history: async () => w.journaled,
    },
    { now: () => Date.now() },
  );
  w.browser = new BrowserSessionService(
    { get: async id => (sessions.has(id) ? {} : undefined) },
    new NodeSessionBrowserLauncher(
      new BrowserProfileStore(w.root),
      WORKERS.start,
      launcherPorts(),
      {
        FY_CHROME_BIN: chrome,
        PATH: process.env.PATH,
        HOME: process.env.HOME,
      },
      undefined,
      { stageDirectory: join(w.root, 'stage'), listenerProver: unprovenListenerProver() },
    ),
    () => Date.now(),
    undefined,
    undefined,
    // What the daemon half binds: a page that closes, however it closed, ends what a person held on it.
    forgetsClosedPages(w.control),
  );
  w.tools = new AgentToolService({
    browser: w.browser,
    control: w.control,
    kernel: browserKernel().kernel,
    policy: { allows: async () => true },
    files: rootFiles(
      workRoots(join(w.root, 'work'), join(w.root, 'work', '.fy')),
      nodeStagedFiles(join(w.root, 'upload'), wallClock()),
    ),
    binaryName: 'fy',
    // No credential is live and no page here is the app's: this world is about the browser, not the pairing screen.
    protection: { now: () => Date.now(), appOrigins: () => new Set(), liveSince: () => false },
  });
}

async function stop(w: World): Promise<void> {
  await w.browser?.closeAll();
  w.site?.stop(true);
  if (w.root !== '') await rm(w.root, { recursive: true, force: true });
}

/** Registers one world for the file: started before its tests, taken down after them. */
export function useAgentBrowserWorld(sessions: ReadonlySet<string>): World {
  return useAgentBrowserWorlds(1, sessions)[0] as World;
}

/** Registers `count` worlds, each a Chrome and a worker of its own, started side by side. */
export function useAgentBrowserWorlds(count: number, sessions: ReadonlySet<string>): readonly World[] {
  const worlds = Array.from({ length: count }, newWorld);
  beforeAll(async () => {
    await Promise.all(worlds.map(async world => await start(world, sessions)));
  }, 60_000);
  afterAll(async () => {
    await Promise.all(worlds.map(async world => await stop(world)));
  });
  return worlds;
}

/**
 * One world, whose cases run one after another. A worker's pages share one navigation record, which the pairing guard
 * reads as it is (a page that opens or closes beside another's act fails the other's check, by design), so cases that
 * overlap each take a world of their own: a Chrome and a worker apiece, and cases within one wait their turn.
 */
export interface Lane {
  readonly world: World;
  run<T>(work: () => Promise<T>): Promise<T>;
}

export function lane(world: World): Lane {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    world,
    run: work => {
      const turn = tail.then(work, work);
      tail = turn.catch(() => undefined);
      return turn;
    },
  };
}
