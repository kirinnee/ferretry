import { afterAll, beforeAll } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core';
import { BrowserWorkerClient } from '../../../daemon/worker/client.ts';
import type { BrowserScreencastFrame } from '../../../contract/wire/browser.ts';
import { type ProcessWorkers, REAL_WORKER } from '../process-workers.ts';
import { wallClock } from '../wall-clock.ts';
import { cdpTap } from '../cdp-tap.ts';

/**
 * WHAT WATCHES A PAGE SHARPLY IN A REAL CHROME: the pages, a viewer that keeps every picture, and the end of a chain of them. Two files use it:
 * device-scale-chrome.test.ts for ordinary pages and device-scale-guarded-chrome.test.ts for pages that hold or held a password field.
 */

/** A slow CI runner, reproduced: the page's own CPU is slowed by this factor (CDP Emulation.setCPUThrottlingRate) for every page this file opens. 1 = off. */
const THROTTLE = Math.max(1, Number(process.env.DSC_CPU_THROTTLE ?? 1) || 1);
const WAIT_MS = 10_000;
/** A late picture, unmasked by mistake, would come with the confirmation a second after the last one: frames are judged until past it. */
export const AFTER_TYPING_MS = 1_500;
/** Quiet for this long means the chain is over: it is longer than the one-second confirmation of a sharp picture. */
const QUIET_MS = 1_300;
export const PHONE = { width: 390, height: 700 } as const;
/** Where the 1 CSS px hairline sits, and the two buttons a click must reach (CSS pixels). */
export const HAIRLINE = { top: 100, left: 20, width: 300 } as const;
export const BUTTONS = { a: { x: 80, y: 230 }, b: { x: 260, y: 330 } } as const;

/** A page that moves while `window.go` is set (a counter and a box, every animation frame) and holds still when it is not; `window.place(x)` moves the box once. */
const MOVING_PAGE = `<!doctype html><title>Moving</title><body style="margin:0;background:#fff">
<div id="box" style="position:absolute;left:20px;top:300px;width:40px;height:40px;background:#000"></div>
<script>
window.go = false; window.ticks = 0; let n = 0;
window.place = x => { document.querySelector("#box").style.left = x + "px"; };
document.addEventListener("mousedown", event => window.place(event.clientX - 20));
const tick = () => { if (window.go) { n += 1; window.ticks = n; window.place(20 + (n * 7) % 300); } requestAnimationFrame(tick); };
requestAnimationFrame(tick);
</script></body>`;

/** A filled password field at (30, 40) 240x40 CSS px: a sharp frame of it must be painted over like any other. */
const SECRET_PAGE = `<!doctype html><title>Secret</title><body style="margin:0;background:#fff">
<input id="secret" type="password" style="position:absolute;left:30px;top:40px;width:240px;height:40px;margin:0;border:0;padding:0;background:#fff;color:#000;font:20px monospace">
<script>document.querySelector("#secret").value = "synthetic-scale-secret-0001"</script></body>`;

/** Red markers locate the fields IN EACH CAPTURE, even if the live DOM has moved on since that picture was taken. */
const MOVING_SECRET_PAGE = `<!doctype html><title>Moving secret</title><body style="margin:0;background:#fff">
<style>input{position:absolute;left:30px;width:240px;height:40px;margin:0;border:0;padding:0;background:#fff;color:#000;font:30px monospace;caret-color:transparent}.mark{position:absolute;left:10px;width:10px;height:40px;background:#f00}</style>
<input id=secret type=password style="top:40px" value="synthetic-moving-secret"><div id=mark class=mark style="top:40px"></div>
<script>let n=0;const field=document.querySelector('#secret');field.addEventListener('input',()=>{
 n++;const y=n%2?180:40;field.style.top=y+'px';document.querySelector('#mark').style.top=y+'px';
 document.querySelector('#extra')?.remove();document.querySelector('#extra-mark')?.remove();
 if(n%3===0){const extra=document.createElement('input');extra.id='extra';extra.type='password';extra.value='synthetic-revealed-secret';extra.style.top='320px';document.body.append(extra);
 const mark=document.createElement('div');mark.id='extra-mark';mark.className='mark';mark.style.top='320px';document.body.append(mark);}
});</script></body>`;

/** The `n`-th `event` brings a filled password field, green so that a picture of it is told at once. */
const BRINGS_A_FIELD = (event: 'scroll' | 'mousemove', n: number): string =>
  `<!doctype html><title>Brings</title><body style="margin:0;background:#fff;height:9000px">
<script>let n=0;addEventListener('${event}',()=>{n+=1;if(n===${String(n)})document.body.insertAdjacentHTML('beforeend',
'<div><form><input type=password value=synthetic-brought-secret style="position:fixed;left:30px;top:40px;width:240px;height:40px;border:0;padding:0;background:#00d000"></form></div>')})</script></body>`;

const PAGE = `<!doctype html><title>Scale</title><body style="margin:0;background:#fff">
<div style="position:absolute;left:${String(HAIRLINE.left)}px;top:${String(HAIRLINE.top)}px;width:${String(HAIRLINE.width)}px;height:1px;background:#000"></div>
<button id="a" style="position:absolute;left:20px;top:200px;width:120px;height:60px;margin:0" onclick="window.hit='a'">A</button>
<button id="b" style="position:absolute;left:200px;top:300px;width:120px;height:60px;margin:0" onclick="window.hit='b'">B</button>
</body>`;

let root = '';
let context: BrowserContext;
let decodingBrowser: Browser;
export let decoder: Page;
export let client: BrowserWorkerClient;
let site: ReturnType<typeof Bun.serve>;
export let pageId = '';
export let raw: Page;
const throttles: CDPSession[] = [];
export let wire: Awaited<ReturnType<typeof cdpTap>>;

function viewer() {
  const frames: BrowserScreencastFrame[] = [];
  let wake: (() => void) | undefined;
  return {
    listener: (value: BrowserScreencastFrame) => {
      frames.push(value);
      wake?.();
    },
    /** The first frame from now on that satisfies `accept`: older frames in flight at a size change are skipped. */
    /** Where "from now on" starts: taken BEFORE the act whose frame is wanted, since a still page sends exactly one and it may land before the act returns. */
    mark: (): number => frames.length,
    all: (): readonly BrowserScreencastFrame[] => frames,
    async next(
      accept: (frame: BrowserScreencastFrame) => boolean,
      what: string,
      from = frames.length,
    ): Promise<BrowserScreencastFrame> {
      const late = Bun.sleep(WAIT_MS).then(() => {
        throw new Error(
          `no ${what} in ${String(WAIT_MS)} ms; frames since: ${JSON.stringify(frames.slice(from).map(each => [each.width, each.height, each.scale, each.dataBase64.length]))}`,
        );
      });
      const found = (async () => {
        for (let seen = from; ; ) {
          const frame = frames.slice(seen).find(accept);
          if (frame !== undefined) return frame;
          seen = frames.length;
          await new Promise<void>(resolve => {
            wake = resolve;
          });
        }
      })();
      return await Promise.race([late, found]);
    },
  };
}

/** What a picture holds, read by a browser that is not the worker's: its pixel size and the ink in a band of one column. */
export async function inspect(
  base64: string,
  mime: 'image/jpeg' | 'image/png',
  band: { readonly x: number; readonly from: number; readonly to: number },
): Promise<{ width: number; height: number; ink: number }> {
  return await decoder.evaluate(
    async ({ base64, mime, band }) => {
      const image = new Image();
      image.src = `data:${mime};base64,${base64}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Chromium did not provide a canvas decoder');
      ctx.drawImage(image, 0, 0);
      let ink = 0;
      for (let y = Math.max(0, band.from); y < Math.min(image.height, band.to); y += 1) {
        const [r = 255, g = 255, b = 255] = ctx.getImageData(band.x, y, 1, 1).data;
        ink += 255 - (r + g + b) / 3;
      }
      return { width: image.width, height: image.height, ink: ink / 255 };
    },
    { base64, mime, band },
  );
}

async function open(path = '/scale'): Promise<void> {
  const earlier = new Set(context.pages());
  pageId = (await client.newPage({ url: `http://127.0.0.1:${String(site.port)}${path}` })).actedPageId;
  const page = context.pages().find(each => !earlier.has(each) && each.url().endsWith(path));
  if (page === undefined) throw new Error('the page did not open');
  raw = page;
  if (THROTTLE > 1) {
    const session = await context.newCDPSession(page);
    await session.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
    throttles.push(session);
  }
  await raw.bringToFront();
}

/** A worker of its own: what one has learned of the browser's fields stays with it. */
const connectWorker = async (workers: ProcessWorkers = REAL_WORKER()): Promise<BrowserWorkerClient> =>
  await BrowserWorkerClient.connect({
    start: workers.start,
    clock: wallClock(),
    endpoint: wire.endpoint,
    stageDirectory: join(root, 'stage'),
    environment: { HOME: process.env.HOME, PATH: process.env.PATH },
    frameIntervalMs: 0,
  });

/** How many of these pictures show the green of a field that is not covered. */
export async function showingGreen(frames: readonly BrowserScreencastFrame[]): Promise<number> {
  return await decoder.evaluate(
    async all => {
      let showing = 0;
      for (const data of all) {
        const image = new Image();
        image.src = `data:image/jpeg;base64,${data}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('no decoder');
        ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
        let green = 0;
        for (let at = 0; at < pixels.length; at += 4)
          if ((pixels[at] ?? 0) < 90 && (pixels[at + 1] ?? 0) > 150 && (pixels[at + 2] ?? 0) < 90) green += 1;
        if (green > 30) showing += 1;
      }
      return showing;
    },
    frames.map(frame => frame.dataBase64),
  );
}

export async function click(at: { readonly x: number; readonly y: number }): Promise<void> {
  const mouse = { kind: 'mouse', button: 'left', clickCount: 1, x: at.x, y: at.y } as const;
  await client.dispatchInput(pageId, { ...mouse, type: 'mousePressed', buttons: 1 });
  await client.dispatchInput(pageId, { ...mouse, type: 'mouseReleased', buttons: 0 });
}

export const scaleOf = (frame: BrowserScreencastFrame): number => frame.scale ?? 1;

/** Every frame from now on, with the time it arrived, kept until the viewer is stopped. */
function timed() {
  const arrivals: Array<{ at: number; scale: number }> = [];
  const base = viewer();
  const latest: { frame?: BrowserScreencastFrame } = {};
  return {
    listener: (value: BrowserScreencastFrame) => {
      arrivals.push({ at: performance.now(), scale: scaleOf(value) });
      latest.frame = value;
      base.listener(value);
    },
    arrivals,
    base,
    latest,
  };
}

/** Opens a page, shows it to a viewer while `work` runs, and closes both whatever happens. */
export async function watched(
  path: string,
  viewport: { readonly width: number; readonly height: number; readonly scale?: number },
  work: (seen: ReturnType<typeof timed>) => Promise<void>,
): Promise<void> {
  await open(path);
  const seen = timed();
  await client.startScreencast(pageId, viewport, seen.listener);
  try {
    await work(seen);
  } finally {
    wire.state.onShot = undefined;
    wire.state.lateRenderMs = undefined;
    await client.stopScreencast(pageId, seen.listener);
    await client.closePage(pageId);
    pageId = '';
  }
}

export const place = async (x: number) =>
  await raw.evaluate(at => (window as unknown as { place(x: number): void }).place(at), x);
export const go = async (on: boolean) =>
  await raw.evaluate(value => {
    (window as unknown as { go: boolean }).go = value;
  }, on);

/** Whether a picture shows the page's black box at `x`, and only there of the places it has been. */
export const boxAt =
  (x: number, ...notAt: readonly number[]) =>
  async (last: BrowserScreencastFrame): Promise<boolean> => {
    const scale = scaleOf(last);
    const inkAt = async (left: number) => {
      const band = { x: Math.round((left + 20) * scale), from: 305 * scale, to: 335 * scale };
      return (await inspect(last.dataBase64, 'image/jpeg', band)).ink / (30 * scale);
    };
    for (const other of notAt) if ((await inkAt(other)) > 0.2) return false;
    return (await inkAt(x)) > 0.8;
  };
export const sharp =
  (right: (last: BrowserScreencastFrame) => Promise<boolean>) =>
  async (last: BrowserScreencastFrame): Promise<boolean> =>
    scaleOf(last) === 2 && (await right(last));

/** Waits until neither a shot nor a frame has happened for `quietMs`, or fails at `deadlineMs`: a page that never goes quiet is the failure, not a slow machine. */
export async function quiet(seen: { arrivals: unknown[] }, quietMs: number, deadlineMs: number): Promise<void> {
  const until = performance.now() + deadlineMs;
  let last = `${String(wire.state.shots)}/${String(seen.arrivals.length)}`;
  let since = performance.now();
  while (performance.now() < until) {
    await Bun.sleep(50);
    const now = `${String(wire.state.shots)}/${String(seen.arrivals.length)}`;
    if (now !== last) {
      last = now;
      since = performance.now();
    } else if (performance.now() - since >= quietMs) return;
  }
  throw new Error(
    `the page was still taking shots or sending frames ${String(deadlineMs)} ms in (shots/frames ${last})`,
  );
}
/**
 * Waits for the END STATE: nothing more is sent, and the last frame is the one `right` asks for. The product looks again a second after a
 * picture, and a starved machine is late with that look, so silence alone is not the end. A viewer left on a wrong picture never gets
 * there, and fails at the deadline with what it was sent.
 */
export async function ends(
  seen: ReturnType<typeof timed>,
  what: string,
  right: (last: BrowserScreencastFrame) => Promise<boolean>,
  quietMs = QUIET_MS,
): Promise<void> {
  const from = performance.now();
  while (performance.now() - from < 20_000) {
    await quiet(seen, quietMs, 20_000);
    if (seen.latest.frame !== undefined && (await right(seen.latest.frame))) return;
  }
  const sent = seen.arrivals.slice(-12).map(each => [Math.round(each.at - from), each.scale]);
  throw new Error(`the viewer was not left on ${what}; last frames as [ms, scale]: ${JSON.stringify(sent)}`);
}

/** Waits until the worker looked at the picture it sent once more and had nothing new to send: a change from now on is no part of that look. */
export async function lookedAgain(seen: { arrivals: unknown[] }): Promise<void> {
  const until = performance.now() + WAIT_MS;
  let shots = wire.state.shots;
  while (performance.now() < until) {
    await Bun.sleep(20);
    if (wire.state.shots === shots) continue;
    shots = wire.state.shots;
    const sent = seen.arrivals.length;
    await Bun.sleep(300);
    if (wire.state.shots === shots && seen.arrivals.length === sent) return;
  }
  throw new Error(`the worker did not look at its picture again in ${String(WAIT_MS)} ms`);
}

/** Runs `work` with a worker that has learned nothing of the browser yet. */
export async function withAnotherWorker(work: () => Promise<void>): Promise<void> {
  const shared = client;
  const workers = REAL_WORKER();
  client = await connectWorker(workers);
  try {
    await work();
  } finally {
    // The worker's own close asks Chrome to end; this Chrome is the file's, shared with the other worker, so this one is only let go.
    workers.crash(0, 'SIGKILL');
    await Bun.sleep(200);
    client = shared;
  }
}

/** The site, the browser and the worker of a file, inside its `describe`. */
export function scaleScreen(): void {
  beforeAll(async () => {
    const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
    if (!executablePath) throw new Error('this proof needs a real Chromium on PATH');
    root = await mkdtemp(join(tmpdir(), 'device-scale-chrome-'));
    site = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: request =>
        new Response(
          {
            '/secret': SECRET_PAGE,
            '/moving-secret': MOVING_SECRET_PAGE,
            '/moving': MOVING_PAGE,
            '/scroll-brings': BRINGS_A_FIELD('scroll', 15),
            '/pointer-brings': BRINGS_A_FIELD('mousemove', 15),
            '/guarded-moving': MOVING_PAGE.replace(
              '<script>',
              '<input id=secret type=password style="position:absolute;left:30px;top:40px;width:240px;height:40px;border:0;padding:0"><script>',
            ),
          }[new URL(request.url).pathname] ?? PAGE,
          {
            headers: { 'content-type': 'text/html' },
          },
        ),
    });
    const args = ['--no-sandbox', '--no-proxy-server', '--disable-background-networking'];
    context = await chromium.launchPersistentContext(join(root, 'profile'), {
      executablePath,
      headless: true,
      viewport: null,
      args: [...args, '--remote-debugging-port=0', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    });
    const cdp = Number((await Bun.file(join(root, 'profile', 'DevToolsActivePort')).text()).split('\n')[0]);
    decodingBrowser = await chromium.launch({ executablePath, headless: true, args });
    decoder = await decodingBrowser.newPage();
    wire = await cdpTap(cdp);
    client = await connectWorker();
  }, 60_000);

  afterAll(async () => {
    if (pageId) await client?.closePage(pageId).catch(() => undefined);
    await client?.close();
    wire?.close();
    for (const session of throttles.splice(0)) await session.detach().catch(() => undefined);
    await context?.close();
    await decodingBrowser?.close();
    site?.stop(true);
    if (root) await rm(root, { recursive: true, force: true });
  });
}
