import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core';
import { BrowserWorkerClient } from '../../../daemon/worker/client.ts';
import { SHARP_RECONCILE_MS } from '../../../daemon/worker/sharp-settle.ts';
import type { BrowserScreencastFrame } from '../../../contract/wire/browser.ts';
import { REAL_WORKER } from '../../support/process-workers.ts';
import { wallClock } from '../../support/wall-clock.ts';
import { cdpTap } from '../../support/cdp-tap.ts';

/**
 * A PHONE WATCHING THE PAGE SHARPLY, AGAINST A REAL CHROME AND THE REAL WORKER.
 *
 * A screen with 2 or 3 device pixels per CSS pixel asks for a scale. The proof is of what only a Chrome can show, all measured on real pixels:
 *   - the frames come at that many pixels (a 1 px line is `scale` px thick) while their reported size stays in CSS pixels, and the page
 *     itself reports the ratio as `devicePixelRatio`;
 *   - a click at CSS coordinates lands on the same element at scale 1, 2 and 3;
 *   - an agent's screenshots are the same size whoever is watching (the whole viewport, and one element);
 *   - a viewport that would pass the pixel cap is drawn at a lower scale, never refused;
 *   - a real change is told from the redraw of the worker's own screenshot, the viewer is left on the last picture, sharp, and then nothing
 *     follows; a page that holds or held a password field is drawn masked in every frame.
 *   - a filled password field that a scroll, or the pointer alone, brings onto a page shows in no picture (all kinds of bringing it, by wheel and
 *     by finger: tests/realworld/worker/scroll-brings-a-field.realworld.test.ts).
 * WHEN a picture is taken is proven on a fake clock, for every timing: tests/unit/worker/sharp-settle.test.ts.
 *
 * Synthetic page; every listener is on an OS-chosen loopback port and no request leaves the machine.
 */

/** A slow CI runner, reproduced: the page's own CPU is slowed by this factor (CDP Emulation.setCPUThrottlingRate) for every page this file opens. 1 = off. */
const THROTTLE = Math.max(1, Number(process.env.DSC_CPU_THROTTLE ?? 1) || 1);
const WAIT_MS = 10_000;
/** A late picture, unmasked by mistake, would come with the confirmation a second after the last one: frames are judged until past it. */
const AFTER_TYPING_MS = 1_500;
/** Quiet for this long means the chain is over: it is longer than the one-second confirmation of a sharp picture. */
const QUIET_MS = 1_300;
const PHONE = { width: 390, height: 700 } as const;
/** Where the 1 CSS px hairline sits, and the two buttons a click must reach (CSS pixels). */
const HAIRLINE = { top: 100, left: 20, width: 300 } as const;
const BUTTONS = { a: { x: 80, y: 230 }, b: { x: 260, y: 330 } } as const;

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
let decoder: Page;
let client: BrowserWorkerClient;
let site: ReturnType<typeof Bun.serve>;
let pageId = '';
let raw: Page;
const throttles: CDPSession[] = [];
let wire: Awaited<ReturnType<typeof cdpTap>>;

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
async function inspect(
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
const connectWorker = async (): Promise<BrowserWorkerClient> =>
  await BrowserWorkerClient.connect({
    start: REAL_WORKER().start,
    clock: wallClock(),
    endpoint: wire.endpoint,
    stageDirectory: join(root, 'stage'),
    environment: { HOME: process.env.HOME, PATH: process.env.PATH },
    frameIntervalMs: 0,
  });

/** How many of these pictures show the green of a field that is not covered. */
async function showingGreen(frames: readonly BrowserScreencastFrame[]): Promise<number> {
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

async function click(at: { readonly x: number; readonly y: number }): Promise<void> {
  const mouse = { kind: 'mouse', button: 'left', clickCount: 1, x: at.x, y: at.y } as const;
  await client.dispatchInput(pageId, { ...mouse, type: 'mousePressed', buttons: 1 });
  await client.dispatchInput(pageId, { ...mouse, type: 'mouseReleased', buttons: 0 });
}

const scaleOf = (frame: BrowserScreencastFrame): number => frame.scale ?? 1;

describe('a screen that watches the page sharply', () => {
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
    for (const session of throttles) await session.detach().catch(() => undefined);
    await context?.close();
    await decodingBrowser?.close();
    site?.stop(true);
    if (root) await rm(root, { recursive: true, force: true });
  });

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
  async function watched(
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

  const place = async (x: number) =>
    await raw.evaluate(at => (window as unknown as { place(x: number): void }).place(at), x);
  const go = async (on: boolean) =>
    await raw.evaluate(value => {
      (window as unknown as { go: boolean }).go = value;
    }, on);

  /** Whether a picture shows the page's black box at `x`, and only there of the places it has been. */
  const boxAt =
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
  const sharp =
    (right: (last: BrowserScreencastFrame) => Promise<boolean>) =>
    async (last: BrowserScreencastFrame): Promise<boolean> =>
      scaleOf(last) === 2 && (await right(last));

  /** Waits until neither a shot nor a frame has happened for `quietMs`, or fails at `deadlineMs`: a page that never goes quiet is the failure, not a slow machine. */
  async function quiet(seen: { arrivals: unknown[] }, quietMs: number, deadlineMs: number): Promise<void> {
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
  async function ends(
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

  it('draws a page two or three times as sharp, tells it its ratio, and lands a click and an agent screenshot as at 1x', async () => {
    await watched('/scale', PHONE, async seen => {
      const inks: number[] = [];
      for (const scale of [1, 2, 3]) {
        const mark = scale === 1 ? 0 : seen.base.mark();
        if (scale > 1) await client.resize(pageId, { ...PHONE, scale });
        const frame = await seen.base.next(
          each => scaleOf(each) === scale && each.width === PHONE.width,
          `frame at ${String(scale)}x`,
          mark,
        );
        // The frame says its size in CSS pixels whatever it holds, and says its scale only when it is above 1.
        expect(frame).toMatchObject({ width: PHONE.width, height: PHONE.height });
        expect(frame.scale).toBe(scale === 1 ? undefined : scale);
        const band = { x: Math.round(150 * scale), from: (HAIRLINE.top - 3) * scale, to: (HAIRLINE.top + 4) * scale };
        const picture = await inspect(frame.dataBase64, 'image/jpeg', band);
        expect([picture.width, picture.height]).toEqual([PHONE.width * scale, PHONE.height * scale]);
        // The ink of a black line on white is its thickness, whatever a JPEG does to its edges: `scale` device pixels.
        expect(picture.ink).toBeGreaterThan(scale * 0.6);
        expect(picture.ink).toBeLessThan(scale * 1.4);
        inks.push(picture.ink);
        expect(await raw.evaluate(() => window.devicePixelRatio)).toBe(scale);

        // An agent's screenshots, of the whole viewport and of one element, are the same size whoever is watching
        const dimensions = async (base64: string): Promise<[number, number]> => {
          const shot = await inspect(base64, 'image/png', { x: 0, from: 0, to: 0 });
          return [shot.width, shot.height];
        };
        const whole = await client.screenshot(pageId);
        const one = await client.screenshot(pageId, { target: { kind: 'selector', selector: '#b' } });
        expect(await dimensions(whole.screenshotBase64)).toEqual([PHONE.width, PHONE.height]);
        expect(await dimensions(one.screenshotBase64)).toEqual([120, 60]);

        // A click at CSS coordinates lands on the same element
        for (const [name, at] of [
          ['a', BUTTONS.a],
          ['b', BUTTONS.b],
        ] as const) {
          await raw.evaluate(() => {
            (window as unknown as { hit?: string }).hit = undefined;
          });
          await click(at);
          const landed = await raw.evaluate(() => (window as unknown as { hit?: string }).hit);
          expect(`${String(scale)}x on ${name}: ${String(landed)}`).toBe(`${String(scale)}x on ${name}: ${name}`);
        }
      }
      expect(inks[1]).toBeGreaterThan((inks[0] ?? 0) * 1.5);
      expect(inks[2]).toBeGreaterThan((inks[1] ?? 0) * 1.2);
    });
  }, 60_000);

  it('lowers a scale that would pass the pixel cap to one that fits, and never refuses it', async () => {
    await watched('/scale', PHONE, async seen => {
      const mark = seen.arrivals.length;
      await client.resize(pageId, { width: 1920, height: 1200, scale: 3 });
      // Chrome may still draw a frame of the old size while it resizes: the picture the viewer is left on is the one judged.
      const wide = async (last: BrowserScreencastFrame) => {
        const picture = await inspect(last.dataBase64, 'image/jpeg', { x: 0, from: 0, to: 0 });
        return last.width === 1920 && picture.width === 1920;
      };
      await ends(seen, 'a picture 1920 px wide', wide, 300);
      expect(seen.arrivals.slice(mark).every(each => each.scale === 1)).toBe(true);
      expect(await raw.evaluate(() => window.devicePixelRatio)).toBe(1);
    });
  }, 60_000);

  it('streams a moving page at 1x while it moves, answers an agent meanwhile, and ends on its last picture, sharp, once it stops', async () => {
    await watched('/moving', { ...PHONE, scale: 2 }, async seen => {
      await seen.base.next(each => scaleOf(each) === 2, 'the first sharp picture of a still page', 0);
      const from = seen.arrivals.length;
      await go(true);
      // A dozen soft frames, or a few seconds: how many a machine draws is no promise of ours.
      const soft = () => seen.arrivals.slice(from).filter(each => each.scale === 1).length;
      const until = performance.now() + 5_000;
      while (soft() < 12 && performance.now() < until) await Bun.sleep(20);
      expect(soft()).toBeGreaterThanOrEqual(2);
      // While it moves a sharp picture may only follow a stall as long as the settle time, never a frame just before it.
      const run = seen.arrivals.slice(from);
      const early = run.filter((each, at) => each.scale === 2 && each.at - (run[at - 1]?.at ?? -Infinity) < 120);
      expect(early).toEqual([]);
      await client.screenshot(pageId);

      await go(false);
      const stoppedFrom = seen.arrivals.length;
      const left = await raw.evaluate(() =>
        Number.parseInt(document.querySelector<HTMLElement>('#box')?.style.left ?? '', 10),
      );
      await ends(seen, 'a sharp picture of the last change', sharp(boxAt(left)));
      expect(seen.arrivals.slice(stoppedFrom).filter(each => each.scale === 2).length).toBeLessThanOrEqual(3);
    });
  }, 60_000);

  it('tells a real change from the redraw of its own screenshot: A -> B -> A -> B ends on B, sharp, and nothing follows', async () => {
    await watched('/moving', { ...PHONE, scale: 2 }, async seen => {
      // The box starts at 20: that is A
      await seen.base.next(each => scaleOf(each) === 2, 'sharp A', 0);
      await Bun.sleep(1_200);
      let mark = seen.base.mark();
      await place(220);
      await seen.base.next(each => scaleOf(each) === 1, 'real B before returning to A', mark);
      await Bun.sleep(60);
      await place(20);
      // The viewer must be ON A before the later B: a machine too slow to draw A in between would have nothing new to show.
      await ends(seen, 'A again, sharp', sharp(boxAt(20, 220)));
      mark = seen.base.mark();
      await place(220);
      await seen.base.next(each => scaleOf(each) === 1, 'the 1x frame of the later real B', mark);
      await ends(seen, 'the later real B, sharp (it must not be taken for an echo)', sharp(boxAt(220, 20)));

      // And a change DURING a real screenshot: it shows C, and the page is back at A before its reply arrives.
      const nextShot = wire.state.shots + 1;
      let during = 0;
      wire.state.onShot = async (stage, index) => {
        if (index !== nextShot) return;
        during += 1;
        await place(stage === 'before' ? 120 : 20);
      };
      await place(20);
      await ends(seen, 'A, sharp, after a screenshot that showed C', sharp(boxAt(20, 120, 220)), 100);
      expect(during).toBe(2);
    });
  }, 60_000);

  // FROM HERE ON the browser context is marked sensitive for good, and every page in it is drawn from the guard's own screenshots (the slow,
  // safe path), so the tests above must not run after these.
  it('guards a page from the moment a password field was in it: one a scroll or the pointer brings, and one nested in a block that is gone again', async () => {
    const shared = client;
    for (const [path, type] of [
      ['/scroll-brings', 'mouseWheel'],
      ['/pointer-brings', 'mouseMoved'],
    ] as const) {
      client = await connectWorker();
      try {
        await watched(path, PHONE, async seen => {
          await seen.base.next(() => true, 'the first picture', 0);
          const before = seen.arrivals.length;
          for (let n = 0; n < 18; n += 1) {
            // A page that scrolls keeps moving on the screen: nothing secret is on it so far
            if (n === 14 && type === 'mouseWheel') expect(seen.arrivals.length - before).toBeGreaterThan(1);
            const at = { x: type === 'mouseMoved' ? 40 + n : 40, y: 300 };
            await client.dispatchInput(pageId, { kind: 'mouse', type, ...at, buttons: 0, deltaX: 0, deltaY: 12 });
          }
          const covered = async (last: BrowserScreencastFrame) =>
            (await inspect(last.dataBase64, 'image/jpeg', { x: 150, from: 45, to: 75 })).ink > 27;
          await ends(seen, 'the covered field', covered, 100);
          expect(await showingGreen(seen.base.all())).toBe(0);
        });
      } finally {
        await client.close();
        client = shared;
      }
    }
    await watched('/moving', { ...PHONE, scale: 2 }, async seen => {
      await seen.base.next(each => scaleOf(each) === 1, 'a native picture: this page is not guarded yet', 0);
      await seen.base.next(each => scaleOf(each) === 2, 'its first sharp picture', 0);
      await raw.evaluate(() => {
        const block = document.createElement('div');
        block.innerHTML = '<form><input type="password"></form>';
        document.body.append(block);
        block.remove();
      });
      // A picture sent before that may still be on its way here
      await Bun.sleep(200);
      const from = seen.arrivals.length;
      await place(60);
      // How long the page then stays quiet is the next test's; here only what kind of pictures bring the change
      await ends(seen, 'the box where it was put', sharp(boxAt(60)), 100);
      // A native picture is always a 1x frame: none was sent any more
      expect(seen.arrivals.slice(from).filter(each => each.scale === 1)).toEqual([]);
    });
  }, 60_000);

  // A slow machine composites a screenshot's redraw LATE: its render time falls after the shot (and its guard) ended. The other latenesses,
  // the ordinary page and the 1x viewer are proven on a fake clock (tests/unit/worker/sharp-settle.test.ts).
  it('a guarded page goes quiet although its screenshots are redrawn 150 ms late, and a change back within one shot still ends on the right picture', async () => {
    await watched('/guarded-moving', { ...PHONE, scale: 2 }, async seen => {
      const late = 150;
      wire.state.lateRenderMs = late;
      await seen.base.next(each => scaleOf(each) === 2, 'first guarded picture', 0);
      // Not one shot or frame for longer than the last look a guarded page may owe (SHARP_RECONCILE_MS after its last change) and its late
      // redraw: nothing is due any more. A page that goes on fails here.
      await quiet(seen, SHARP_RECONCILE_MS + 500 + late * 2, 12_000);
      wire.state.lateRenderMs = undefined;

      // A -> B -> A: the next REAL capture sees B; while its reply is held, the page returns to A.
      const nextShot = wire.state.shots + 1;
      wire.state.onShot = async (stage, index) => {
        if (index === nextShot) await place(stage === 'before' ? 220 : 60);
      };
      await place(60);
      // Every picture before the right one shows the box elsewhere (at 20, then at 220), so no long quiet is needed to tell it
      await ends(seen, 'the box back where it was (A)', sharp(boxAt(60, 220)), 100);
    });
  }, 60_000);

  it('a filled password field is painted over in EVERY sent frame while it is typed in, at every scale, with truthful decoded sizes through rapid resizes', async () => {
    let frames: readonly BrowserScreencastFrame[] = [];
    await watched('/secret', PHONE, async seen => {
      await raw.locator('#secret').focus();
      // What a person types is taken once they were shown the page.
      await seen.base.next(() => true, 'the first masked picture', 0);
      // This used to race a pre-resize guarded shot against the new scale label.
      for (const scale of [2, 1, 3, 2, 1, 2]) {
        await client.resize(pageId, { ...PHONE, scale });
        for (const text of ['a', 'b', 'c']) await client.dispatchInput(pageId, { kind: 'insertText', text });
      }
      // Then the scales it rushed through, each on its own, so that every one is certain to be among the judged pictures
      for (const scale of [3, 1]) {
        const mark = seen.base.mark();
        await client.resize(pageId, { ...PHONE, scale });
        await seen.base.next(each => scaleOf(each) === scale, `frame at ${String(scale)}x`, mark);
      }
      await Bun.sleep(AFTER_TYPING_MS);
      frames = seen.base.all();
    });
    expect(new Set(frames.map(scaleOf))).toEqual(new Set([1, 2, 3]));
    for (const frame of frames) {
      const scale = scaleOf(frame);
      const picture = await inspect(frame.dataBase64, 'image/jpeg', {
        x: 150 * scale,
        from: 50 * scale,
        to: 70 * scale,
      });
      expect([picture.width, picture.height]).toEqual([PHONE.width * scale, PHONE.height * scale]);
      // The dots a password shows could never fill a column: a black box over the field does. Beside the field nothing is painted.
      expect(picture.ink / (20 * scale)).toBeGreaterThan(0.9);
      const beside = { x: 350 * scale, from: 50 * scale, to: 70 * scale };
      expect((await inspect(frame.dataBase64, 'image/jpeg', beside)).ink / (20 * scale)).toBeLessThan(0.1);
    }
  }, 60_000);

  it('typing that moves or reveals a password field advances and masks EVERY frame, at 2x and at 1x', async () => {
    await watched('/moving-secret', { ...PHONE, scale: 2 }, async seen => {
      await raw.locator('#secret').focus();
      await seen.base.next(each => scaleOf(each) === 2, 'the first masked picture', 0);
      const frames = seen.base.all();
      const before = frames.length;
      for (let n = 0; n < 12; n++) {
        if (n === 6) {
          const mark = seen.base.mark();
          await client.resize(pageId, PHONE);
          await seen.base.next(each => scaleOf(each) === 1, 'the first masked picture at 1x', mark);
        }
        await client.dispatchInput(pageId, { kind: 'insertText', text: 'x' });
        await Bun.sleep(20);
      }
      // Must advance DURING typing, not only when the final input releases the pipeline.
      expect(frames.length - before).toBeGreaterThan(2);
      await Bun.sleep(AFTER_TYPING_MS);
      // One picture came with the resize: a second one at 1x is of the typing
      expect(frames.filter(each => scaleOf(each) === 1).length).toBeGreaterThan(1);
      for (const frame of frames) {
        const density = scaleOf(frame);
        const positions = await decoder.evaluate(
          async ({ data, density }) => {
            const image = new Image();
            image.src = `data:image/jpeg;base64,${data}`;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.width;
            canvas.height = image.height;
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('no decoder');
            ctx.drawImage(image, 0, 0);
            return [40, 180, 320].filter(y => {
              const [r = 0, g = 255, b = 255] = ctx.getImageData(15 * density, (y + 15) * density, 1, 1).data;
              return r > 200 && g < 50 && b < 50;
            });
          },
          { data: frame.dataBase64, density },
        );
        expect(positions.length).toBeGreaterThan(0);
        for (const top of positions) {
          const picture = await inspect(frame.dataBase64, 'image/jpeg', {
            x: 150 * density,
            from: (top + 10) * density,
            to: (top + 30) * density,
          });
          expect([picture.width, picture.height]).toEqual([PHONE.width * density, PHONE.height * density]);
          expect(picture.ink / (20 * density)).toBeGreaterThan(0.9);
        }
      }
    });
  }, 60_000);
});
