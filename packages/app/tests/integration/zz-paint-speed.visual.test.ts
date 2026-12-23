/**
 * SCRATCH, not for merge: the SPEED table for "Paint, the paper". The real app over the invented fake machine of
 * `fixtures/zz-paint-scene.tsx`, in the Paint look, with the CPU slowed 6x by CDP. One JSON line per scenario x width is
 * appended to FY_SPEED_OUT (and printed with a SPEED prefix). Nothing here is real data.
 *   FY_SPEED_LABEL   which tree this is (new | old-a | old-b)     FY_SPEED_ROUND   the round number
 *   FY_SPEED_OUT     the jsonl file                                FY_SPEED_RATE    CPU slowdown (default 6)
 *   FY_SPEED_WIDTHS  e.g. 390,1280                                 FY_SPEED_SCENARIOS  e.g. A,Atrace,Afold,B,C
 */
import { it, setDefaultTimeout } from 'bun:test';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { cpus, hostname, loadavg } from 'node:os';
import { dirname, join } from 'node:path';
import type { CDPSession, Page } from 'playwright-core';
import { sharedChromium, settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(240_000);
const here = new URL('./fixtures/', import.meta.url).pathname;
const scene = visualScene({ entry: join(here, 'zz-paint-scene.tsx'), shots: 'PAINTSPEED' });
const LABEL = process.env.FY_SPEED_LABEL ?? 'unlabelled';
const ROUND = Number(process.env.FY_SPEED_ROUND ?? '1');
const OUT = process.env.FY_SPEED_OUT ?? '';
const RATE = Number(process.env.FY_SPEED_RATE ?? '6');
const WIDTHS = (process.env.FY_SPEED_WIDTHS ?? '390,1280').split(',').map(Number);
const SCHEMES = (process.env.FY_SPEED_SCHEMES ?? 'light,dark').split(',') as ('light' | 'dark')[];
const SCENARIOS = (process.env.FY_SPEED_SCENARIOS ?? 'A,D,Atrace').split(',');
const STEPS = Number(process.env.FY_SPEED_STEPS ?? '50');
let LOOK = 'style=paint&palette=watercolour&mode=light';

const emit = (rec: Record<string, unknown>): void => {
  const line = JSON.stringify({ label: LABEL, round: ROUND, rate: RATE, ...rec });
  console.log(`SPEED ${line}`);
  if (OUT === '') return;
  mkdirSync(dirname(OUT), { recursive: true });
  appendFileSync(OUT, `${line}\n`);
};

const pct = (sorted: readonly number[], p: number): number =>
  sorted.length === 0 ? Number.NaN : (sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] as number);
const r2 = (n: number): number => Math.round(n * 100) / 100;

/** Frame durations from rAF timestamps: the gap between two callbacks. The first gap (loop start) is dropped. */
const frameStats = (stamps: readonly number[]) => {
  const d: number[] = [];
  for (let i = 2; i < stamps.length; i += 1) d.push((stamps[i] as number) - (stamps[i - 1] as number));
  const s = [...d].sort((a, b) => a - b);
  const span = stamps.length > 1 ? (stamps.at(-1) as number) - (stamps[0] as number) : 0;
  return {
    n: d.length,
    p50: r2(pct(s, 50)),
    p95: r2(pct(s, 95)),
    p99: r2(pct(s, 99)),
    max: r2(s.at(-1) ?? Number.NaN),
    mean: r2(d.length === 0 ? Number.NaN : d.reduce((a, b) => a + b, 0) / d.length),
    over16: d.filter(x => x > 16.7).length,
    over50: d.filter(x => x > 50).length,
    spanMs: Math.round(span),
  };
};

const startFrames = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __ft: number[]; __ev: number[]; __run: boolean };
    w.__ft = [];
    w.__ev = [];
    w.__run = true;
    try {
      new PerformanceObserver(list => {
        for (const e of list.getEntries()) w.__ev.push(e.duration);
      }).observe({ type: 'event', durationThreshold: 16 } as PerformanceObserverInit);
    } catch {
      // an old engine has no event timing: the slow-input count stays 0
    }
    const tick = (t: number) => {
      if (!w.__run) return;
      w.__ft.push(t);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
const stopFrames = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __ft: number[]; __ev: number[]; __run: boolean };
    w.__run = false;
    return { stamps: w.__ft, ev: w.__ev };
  });

const trace = (rec: unknown): unknown => rec;

/** The page as the real app draws it, transitions off, then the CPU slowed. */
const ready = async (page: Page, path: string, sel: string): Promise<CDPSession> => {
  const origin = scene.origin();
  await page.goto(`${origin}${path}`);
  await page.waitForSelector(sel, { timeout: 60_000 });
  await settled(page);
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none !important}' });
  await settled(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
  return cdp;
};

/** Finds what scrolls the list, marks it, and says how far it can go. */
const findScroller = (page: Page, chat = false) =>
  page.evaluate(chatMode => {
    const row = document.querySelector('[data-sbar-session]');
    let el: HTMLElement | null = row instanceof HTMLElement ? row.parentElement : null;
    if (chatMode) {
      el = null;
      let best = 0;
      for (const e of document.querySelectorAll<HTMLElement>('*')) {
        const oy = getComputedStyle(e).overflowY;
        const room = e.scrollHeight - e.clientHeight;
        if ((oy === 'auto' || oy === 'scroll') && room > best && e.clientWidth > 200) { best = room; el = e; }
      }
    }
    while (!chatMode && el !== null && el !== document.body) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 4) break;
      el = el.parentElement;
    }
    const root = document.scrollingElement as HTMLElement;
    const scroller = el === null || el === document.body ? root : el;
    scroller.setAttribute('data-speed-scroller', '1');
    const r = scroller === root ? { x: 0, y: 0, width: innerWidth, height: innerHeight } : scroller.getBoundingClientRect();
    return {
      rows: document.querySelectorAll('[data-sbar-session]').length,
      tag: `${scroller.tagName.toLowerCase()}.${String(scroller.className).slice(0, 60)}`,
      isRoot: scroller === root,
      max: scroller.scrollHeight - scroller.clientHeight,
      cx: Math.round(Math.max(0, r.x) + Math.min(r.width, innerWidth) / 2),
      cy: Math.round(Math.max(0, r.y) + Math.min(r.height, innerHeight) / 2),
    };
  }, chat);
const scrollTop = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector('[data-speed-scroller]') as HTMLElement | null;
    return el === null ? -1 : el.scrollTop;
  });

/** Wheel steps down then up (the way a thumb or a mouse wheel scrolls). `flip` changes the viewport height mid-scroll. */
const scrollList = async (
  page: Page,
  cdp: CDPSession,
  flip?: { readonly low: number; readonly high: number; readonly width: number },
  chat = false,
) => {
  const info = await findScroller(page, chat);
  if (process.env.FY_SPEED_TOUCH === '1' && page.viewportSize() !== null && (page.viewportSize() as { width: number }).width <= 480) {
    // a real finger: touchStart, a run of touchMove, touchEnd (the compositor scrolls it); a swipe is at most 600 px
    const vh = (page.viewportSize() as { height: number }).height;
    const swipe = async (dir: 1 | -1) => {
      const from = dir === 1 ? info.cy + 190 : info.cy - 190;
      const to = from - dir * 380;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: info.cx, y: from }] } as never);
      for (let k = 1; k <= 12; k += 1) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: info.cx, y: Math.round(from + ((to - from) * k) / 12) }],
        } as never);
        await page.waitForTimeout(16);
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] } as never);
      await page.waitForTimeout(120);
    };
    let swipes = 0;
    let folded = 0;
    const flipNow = async () => {
      if (flip === undefined) return;
      if (swipes === 6 || swipes === 18) await page.setViewportSize({ width: flip.width, height: flip.low });
      if (swipes === 12 || swipes === 24) await page.setViewportSize({ width: flip.width, height: flip.high });
      folded += 1;
    };
    let mode = 'touch-drag';
    for (; swipes < 60 && (await scrollTop(page)) < info.max - 60; swipes += 1) {
      await swipe(1);
      await flipNow();
      if (swipes === 1 && (await scrollTop(page)) <= 0) {
        mode = 'scrollBy';
        break;
      }
    }
    const stepBy = async (sign: 1 | -1) => {
      for (let i = 0; i < 60; i += 1) {
        await page.evaluate(
          d => (document.querySelector('[data-speed-scroller]') as HTMLElement).scrollBy(0, d),
          sign * Math.ceil(info.max / 50),
        );
        if (flip !== undefined && (i === 15 || i === 40)) {
          await page.setViewportSize({ width: flip.width, height: i === 15 ? flip.low : flip.high });
          folded += 1;
        }
        await page.waitForTimeout(40);
      }
    };
    if (mode === 'scrollBy') await stepBy(1);
    const reachDown = await scrollTop(page);
    const down = swipes;
    if (mode === 'touch-drag')
      for (swipes = 0; swipes < 60 && (await scrollTop(page)) > 60; swipes += 1) {
        await swipe(-1);
        await flipNow();
      }
    else await stepBy(-1);
    await page.waitForTimeout(300);
    return { ...info, mode, delta: down, reachDown, end: await scrollTop(page), folds: folded };
  }
  const delta = Math.max(40, Math.round(info.max / STEPS));
  await page.mouse.move(info.cx, info.cy);
  let mode: 'wheel' | 'scrollBy' = 'wheel';
  let reachDown = 0;
  const flipAt = new Set(flip === undefined ? [] : [15, 35, STEPS + 15, STEPS + 35]);
  let lowNext = true;
  for (let i = 0; i < STEPS * 2; i += 1) {
    const dy = i < STEPS ? delta : -delta;
    if (mode === 'wheel') await page.mouse.wheel(0, dy);
    else await page.evaluate(d => (document.querySelector('[data-speed-scroller]') as HTMLElement).scrollBy(0, d), dy);
    if (i === 3 && mode === 'wheel' && (await scrollTop(page)) <= 0) mode = 'scrollBy';
    if (flip !== undefined && flipAt.has(i)) {
      await page.setViewportSize({ width: flip.width, height: lowNext ? flip.low : flip.high });
      lowNext = !lowNext;
    }
    await page.waitForTimeout(40);
    if (i === STEPS - 1) reachDown = await scrollTop(page);
  }
  await page.waitForTimeout(300);
  return { ...info, mode, delta, reachDown, end: await scrollTop(page) };
};

const NAMES = [
  'Paint',
  'PrePaint',
  'Layerize',
  'UpdateLayer',
  'UpdateLayerTree',
  'Layout',
  'RasterTask',
  'ImageDecodeTask',
  'DrawFrame',
  'CompositeLayers',
  'Commit',
  'FunctionCall',
  'FireAnimationFrame',
];
interface TraceEvent {
  readonly name?: string;
  readonly ph?: string;
  readonly dur?: number;
  readonly args?: { readonly data?: Record<string, unknown> };
}
const analyseTrace = (buf: Buffer, vw: number, vh: number) => {
  const parsed = JSON.parse(buf.toString('utf8')) as { traceEvents?: TraceEvent[] } | TraceEvent[];
  const events = Array.isArray(parsed) ? parsed : (parsed.traceEvents ?? []);
  const counts: Record<string, number> = {};
  const ms: Record<string, number> = {};
  for (const e of events) {
    if (e.name === undefined || !NAMES.includes(e.name)) continue;
    if (e.ph !== 'X' && e.ph !== 'B') continue;
    counts[e.name] = (counts[e.name] ?? 0) + 1;
    ms[e.name] = (ms[e.name] ?? 0) + (e.dur ?? 0) / 1000;
  }
  const paints = events.filter(e => e.name === 'Paint' && (e.ph === 'X' || e.ph === 'B'));
  const byNode: Record<string, number> = {};
  const layers = new Set<unknown>();
  const nodes = new Set<unknown>();
  let full = 0;
  let area = 0;
  for (const p of paints) {
    const d = p.args?.data ?? {};
    const key = `L${String(d.layerId)} ${String(d.nodeName ?? `node${String(d.nodeId)}`).slice(0, 60)}`;
    byNode[key] = (byNode[key] ?? 0) + 1;
    layers.add(d.layerId);
    nodes.add(d.nodeId);
    const c = d.clip;
    if (Array.isArray(c) && c.length >= 8) {
      const xs = [c[0], c[2], c[4], c[6]] as number[];
      const ys = [c[1], c[3], c[5], c[7]] as number[];
      const a = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
      area += a;
      if (a >= 0.9 * vw * vh) full += 1;
    }
  }
  const top = Object.entries(byNode)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12);
  const ground = Object.entries(byNode)
    .filter(([k]) => /^(#document|HTML|BODY)/u.test(k))
    .reduce((a, [, v]) => a + v, 0);
  const roundMs = Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, r2(v)]));
  return {
    events: events.length,
    counts,
    ms: roundMs,
    paintN: paints.length,
    paintLayers: layers.size,
    paintNodes: nodes.size,
    paintFullViewport: full,
    paintAreaViewports: r2(area / (vw * vh)),
    paintGround: ground,
    paintByNode: top,
  };
};

const gpuOnce = async (): Promise<void> => {
  const browser = await sharedChromium();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const webgl = await page.evaluate(() => {
    const c = document.createElement('canvas');
    const gl = (c.getContext('webgl') ?? c.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (gl === null) return { renderer: 'no webgl', vendor: '' };
    const x = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: String(x === null ? gl.getParameter(gl.RENDERER) : gl.getParameter(x.UNMASKED_RENDERER_WEBGL)),
      vendor: String(x === null ? gl.getParameter(gl.VENDOR) : gl.getParameter(x.UNMASKED_VENDOR_WEBGL)),
    };
  });
  let features: unknown = null;
  try {
    const s = await browser.newBrowserCDPSession();
    const info = (await s.send('SystemInfo.getInfo' as never)) as { gpu?: { featureStatus?: unknown; devices?: unknown[] } };
    features = { featureStatus: info.gpu?.featureStatus, devices: info.gpu?.devices };
    await s.detach();
  } catch (error) {
    features = { error: String(error) };
  }
  emit({ kind: 'env', webgl, features, version: browser.version(), ua: await page.evaluate(() => navigator.userAgent) });
  await ctx.close();
};

const TYPED = 'Add a retry limit to the webhook sender and cover it with a test.'.slice(0, 60);

const hostInfo = (when: string) =>
  emit({ kind: 'host', when, host: hostname(), cpus: cpus().length, model: cpus()[0]?.model, load: loadavg(), loadProc: readFileSync('/proc/loadavg', 'utf8').trim() });
it('host before', () => hostInfo('before'));
for (const scheme of SCHEMES)
for (const width of WIDTHS)
  for (const sc of SCENARIOS) {
    if (sc === 'Atrace' && width < 800 && process.env.FY_SPEED_TRACE390 !== '1') continue;
    it(`${LABEL} r${ROUND} ${sc} ${width} ${scheme}`, async () => {
      LOOK = `style=paint&palette=watercolour&mode=${scheme}`;
      if (sc === SCENARIOS[0] && width === WIDTHS[0] && scheme === SCHEMES[0] && LABEL !== '' && process.env.FY_SPEED_GPU !== '0') await gpuOnce();
      const phone = width <= 480;
      const height = 800;
      const cell = { width, scheme, height };
      const ctxOpts = { context: { deviceScaleFactor: phone ? 3 : 1 } };
      const base = { kind: 'run', scenario: sc, width, scheme, dsf: phone ? 3 : 1 };
      if (phone === false && sc === 'Afold') return;
      await scene.open(
        cell,
        async page => {
          if (sc === 'A' || sc === 'Atrace' || sc === 'Afold') {
            const cdp = await ready(page, `/d/ws/ferrets?rows=240&${LOOK}`, '[data-sbar-session]');
            const flip = sc === 'Afold' ? { low: 700, high: 800, width } : undefined;
            if (sc === 'Atrace') {
              const browser = await sharedChromium();
              await browser.startTracing(page, {
                categories: [
                  '-*',
                  'devtools.timeline',
                  'disabled-by-default-devtools.timeline',
                  'disabled-by-default-devtools.timeline.frame',
                  'cc',
                  'gpu',
                  'viz',
                  'blink',
                ],
              });
              const info = await scrollList(page, cdp);
              const buf = await browser.stopTracing();
              emit({ ...base, scroll: info, ...trace(analyseTrace(buf, width, height)) });
            } else {
              await startFrames(page);
              const info = await scrollList(page, cdp, flip);
              const { stamps, ev } = await stopFrames(page);
              emit({ ...base, scroll: info, frames: frameStats(stamps), evSlow: ev.length });
            }
            await cdp.detach();
          } else if (sc === 'D') {
            const cdp = await ready(page, `/d/ws/ferrets/mika/chat?chat=long&${LOOK}`, '[data-composer-send]');
            await startFrames(page);
            const info = await scrollList(page, cdp, undefined, true);
            const { stamps, ev } = await stopFrames(page);
            emit({ ...base, scroll: info, frames: frameStats(stamps), evSlow: ev.length });
            await cdp.detach();
          } else if (sc === 'B') {
            const cdp = await ready(page, `/d/ws/ferrets/mika/chat?${LOOK}`, '[data-composer-send]');
            const box = page
              .locator('.fy-composer-row')
              .locator('textarea, [contenteditable="true"], [role="textbox"], input:not([type="file"])')
              .first();
            await box.click();
            await page.waitForTimeout(300);
            await startFrames(page);
            await page.keyboard.type(TYPED, { delay: 30 });
            await page.waitForTimeout(150);
            await page.keyboard.press('Control+A');
            await page.keyboard.press('Backspace');
            await page.waitForTimeout(400);
            const { stamps, ev } = await stopFrames(page);
            emit({ ...base, typed: TYPED.length, frames: frameStats(stamps), evSlow: ev.length, evMax: r2(Math.max(0, ...ev)) });
            await cdp.detach();
          } else if (sc === 'C') {
            const cdp = await ready(page, `/d/ws/settings/device?${LOOK}&dialogToggle=1`, '[data-speed-open]');
            await startFrames(page);
            for (let i = 0; i < 10; i += 1) {
              await page.locator('[data-speed-open]').click();
              await page.waitForSelector('[role="dialog"]', { timeout: 20_000 });
              await page.waitForTimeout(250);
              await page.locator('[role="dialog"] button[aria-label="Close"]').first().click();
              await page.waitForSelector('[role="dialog"]', { state: 'detached', timeout: 20_000 });
              await page.waitForTimeout(150);
            }
            const { stamps, ev } = await stopFrames(page);
            emit({ ...base, cycles: 10, frames: frameStats(stamps), evSlow: ev.length, evMax: r2(Math.max(0, ...ev)) });
            await cdp.detach();
          }
        },
        ctxOpts,
      );
    });
  }

it('host after', () => hostInfo('after'));
