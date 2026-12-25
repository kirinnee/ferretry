/** THROWAWAY (never merged): runs a face file's code with a tiny stand-in for the words and draws its HTML + CSS in Chrome, for pictures. */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

setDefaultTimeout(120_000);
const SHOTS = process.env.FY_FACE_SHOTS_DIR ?? '/tmp/face-plain-shots';
const FILE = process.env.FY_FACE_FILE ?? resolve(import.meta.dir, 'fixtures/cheap-garden.html');
let browser: Browser;

const NAMES = ['Wren', 'Otter', 'Pip', 'Moss', 'Juniper', 'Basil', 'Clover', 'Sage', 'Fern', 'Hazel'];
const STATES = ['working', 'needs-you', 'idle', 'waits', 'starting', 'stopped', 'working', 'idle'] as const;
const ferrets = (n: number) =>
  Array.from({ length: n }, (_u, at) => ({
    asks: 0,
    harness: 'claude',
    id: at + 1,
    minutes: (at * 7) % 50,
    name: at < NAMES.length ? (NAMES[at] as string) : `Ferret ${at + 1}`,
    state: STATES[at % STATES.length] as string,
  }));
const TOKENS = {
  light: '--fg:#1d1d1f;--fg-soft:#3a3a3f;--muted:#6b6b73;--faint:#a0a0a8;--bg:#fbfbfc;--surface:#ffffff;--surface-2:#f1f1f4;--border:#d6d6dc;--accent:#4f46e5;--ok:#1f8f4e;--warn:#c2570c;--err:#b3261e',
  dark: '--fg:#ececf1;--fg-soft:#c4c4cc;--muted:#9a9aa5;--faint:#6a6a75;--bg:#15161a;--surface:#1f2026;--surface-2:#2a2b33;--border:#3a3b45;--accent:#8b83ff;--ok:#4cc38a;--warn:#f0a35c;--err:#ff7b72',
};

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(SHOTS, { recursive: true });
}, 120_000);

it('draws the face at every size', async () => {
  const text = await readFile(FILE, 'utf8');
  const css = /<style>([\s\S]*?)<\/style>/u.exec(text)?.[1] ?? '';
  const code = /<script type="fy\/face">([\s\S]*?)<\/script>/u.exec(text)?.[1] ?? '';
  const cells: [number, number, number, boolean][] = [];
  for (const n of [0, 3, 12, 40, 100, 200]) cells.push([n, 390, 640, true], [n, 1280, 720, true]);
  cells.push([12, 390, 640, false], [12, 1280, 720, false], [3, 390, 640, false]);
  for (const n of [3, 40, 100, 200]) cells.push([n, 1280, 720, false]);
  for (const n of [40, 100, 200]) cells.push([n, 390, 640, false]);
  const lines: string[] = [];
  for (const [n, w, h, dark] of cells) {
    let draw: (world: unknown) => string = () => '';
    const everyList: (() => void)[] = [];
    const glides = new Map<string, { from: number; to: number; t0: number; secs: number }>();
    const store = new Map<string, unknown>();
    const words = {
      face: (fn: typeof draw) => {
        draw = fn;
      },
      state: (name: string, start: unknown) => [
        store.has(name) ? store.get(name) : start,
        (next: unknown) => store.set(name, typeof next === 'function' ? (next as (x: unknown) => unknown)(store.get(name) ?? start) : next),
      ],
      every: (_s: number, fn: () => void) => void everyList.push(fn),
      glide: (name: string, target: number, secs: number) => {
        const now = Date.now();
        const g = glides.get(name);
        if (g === undefined) {
          glides.set(name, { from: target, to: target, t0: now, secs });
          return target;
        }
        const at = (): number => g.from + (g.to - g.from) * (1 - (1 - Math.min(1, (now - g.t0) / (g.secs * 1000))) ** 2);
        if (Math.abs(g.to - target) > 0.5) {
          g.from = at();
          g.to = target;
          g.t0 = now;
        }
        return at();
      },
      steady: (t: string) => {
        let a = 7;
        for (const c of t) a = (a * 31 + c.charCodeAt(0)) % 100003;
        return (a % 1000) / 1000;
      },
      tap: () => {},
      key: () => {},
      open: () => {},
      close: () => {},
      go: () => {},
    };
    new Function(...Object.keys(words), code)(...Object.values(words));
    const list = ferrets(n);
    const out = draw({ dark, ferrets: list, height: h, needsYou: list.filter(f => f.state === 'needs-you').length, phone: w < 600, still: false, width: w });
    const shell = (html: string): string => `<!doctype html><html><head><meta charset="utf-8"><style>:root{${dark ? TOKENS.dark : TOKENS.light}}html,body{margin:0;height:100%;font:14px system-ui,sans-serif;background:var(--bg);color:var(--fg)}</style><style>${css}</style></head><body>${html}</body></html>`;
    const page = await browser.newPage({ viewport: { height: h, width: w } });
    if (n === 12 && w === 1280 && dark) {
      // three pictures one second apart, after the step changed: they walk.
      const world = { dark, ferrets: list, height: h, needsYou: list.filter(f => f.state === 'needs-you').length, phone: false, still: false, width: w };
      draw(world);
      for (const fn of everyList) fn();
      for (let frame = 0; frame < 3; frame += 1) {
        await page.setContent(shell(draw(world)));
        await page.screenshot({ fullPage: true, path: join(SHOTS, `garden-move-${frame}.png`) });
        await Bun.sleep(1000);
      }
    }
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.setContent(shell(out));
    await Bun.sleep(900);
    const name = `garden-${n}-${w}-${dark ? 'dark' : 'light'}`;
    await page.screenshot({ fullPage: true, path: join(SHOTS, `${name}.png`) });
    const count = await page.evaluate(() => document.querySelectorAll('*').length);
    lines.push(`${name}: elements=${count} html=${out.length} errors=${errors.length}`);
    await page.close();
  }
  console.log(`GARDEN PLAIN\n${lines.join('\n')}`);
  expect(lines.length).toBe(cells.length);
});

/** The single-chat look: with a ferret chosen (the chat's place is a dashed box here) and without (the list to choose from). */
it('draws the single look with and without a chosen ferret', async () => {
  const text = await readFile(resolve(import.meta.dir, 'fixtures/cheap-single.html'), 'utf8');
  const css = /<style>([\s\S]*?)<\/style>/u.exec(text)?.[1] ?? '';
  const code = /<script type="fy\/face">([\s\S]*?)<\/script>/u.exec(text)?.[1] ?? '';
  const lines: string[] = [];
  for (const [label, open, calm, w, h] of [['chosen', 2, false, 390, 640], ['chosen', 2, false, 1280, 720], ['none', undefined, true, 390, 640], ['none', undefined, true, 1280, 720]] as const) {
    let draw: (world: unknown) => string = () => '';
    const store = new Map<string, unknown>();
    const words = {
      face: (fn: typeof draw) => {
        draw = fn;
      },
      state: (name: string, start: unknown) => [store.has(name) ? store.get(name) : start, (next: unknown) => store.set(name, next)],
      every: () => {}, glide: (_n: string, t: number) => t, steady: () => 0.5, tap: () => {}, key: () => {}, open: () => {}, close: () => {}, go: () => {},
    };
    new Function(...Object.keys(words), code)(...Object.values(words));
    const list = ferrets(8).map(f => (calm && f.state === 'needs-you' ? { ...f, state: 'waits' } : f));
    const html = draw({ dark: false, ferrets: list, height: h, needsYou: list.filter(f => f.state === 'needs-you').length, open, phone: w < 600, still: false, width: w });
    const page = await browser.newPage({ viewport: { height: h, width: w } });
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>:root{${TOKENS.light}}html,body{margin:0;height:100%;font:14px system-ui,sans-serif;background:var(--bg);color:var(--fg)}fy-part{display:block;border:2px dashed #999;margin:8px;text-align:center;padding-top:40px}</style><style>${css}</style></head><body>${html}</body></html>`);
    await page.screenshot({ fullPage: true, path: join(SHOTS, `single-${label}-${w}.png`) });
    lines.push(`single-${label}-${w}`);
    await page.close();
  }
  console.log(`SINGLE PLAIN\n${lines.join('\n')}`);
});

const draw0 = (text: string, n: number, w: number, h: number, dark: boolean, still = false) => {
  const css = /<style>([\s\S]*?)<\/style>/u.exec(text)?.[1] ?? '';
  const code = /<script type="fy\/face">([\s\S]*?)<\/script>/u.exec(text)?.[1] ?? '';
  let draw: (world: unknown) => string = () => '';
  const store = new Map<string, unknown>();
  const words = {
    face: (fn: typeof draw) => { draw = fn; },
    state: (name: string, start: unknown) => [store.has(name) ? store.get(name) : start, (next: unknown) => store.set(name, next)],
    every: () => {}, glide: (_n: string, t: number) => t,
    steady: (t: string) => { let a = 7; for (const c of t) a = (a * 31 + c.charCodeAt(0)) % 100003; return (a % 1000) / 1000; },
    tap: () => {}, key: () => {}, open: () => {}, close: () => {}, go: () => {},
  };
  new Function(...Object.keys(words), code)(...Object.values(words));
  const list = ferrets(n);
  const html = draw({ dark, ferrets: list, height: h, needsYou: list.filter(f => f.state === 'needs-you').length, phone: w < 600, still, width: w });
  const shell = (inner: string): string => `<!doctype html><html><head><meta charset="utf-8"><style>:root{${dark ? TOKENS.dark : TOKENS.light}}html,body{margin:0;height:100%;font:14px system-ui,sans-serif;background:var(--bg);color:var(--fg)}${css}</style></head><body><div id="root">${inner}</div></body></html>`;
  return { html, shell };
};

/** THE RUNNING by CSS: one page that stays open, six pictures 2.5 s apart, and where each runner is (its css translation) at each. */
it('draws six frames of the lawn (css running) and measures the way of every runner', async () => {
  const text = await readFile(FILE, 'utf8');
  const report: string[] = [];
  for (const [n, w, h] of [[12, 390, 700], [12, 1280, 720], [40, 390, 700], [40, 1280, 720]] as const) {
    const { html, shell } = draw0(text, n, w, h, false);
    const page = await browser.newPage({ viewport: { height: h, width: w } });
    await page.setContent(shell(html));
    const xs: number[][] = [];
    for (let frame = 0; frame < 6; frame += 1) {
      await page.screenshot({ fullPage: true, path: join(SHOTS, `lawn-${n}-${w}-f${frame}.png`) });
      xs.push(await page.evaluate(() => [...document.querySelectorAll('.run')].filter(el => el.querySelector('.turn')).map(el => new DOMMatrix(getComputedStyle(el).transform).m41)));
      await Bun.sleep(2500);
    }
    const runners = (xs[0] ?? []).length;
    const ways: string[] = [];
    for (let r = 0; r < runners; r += 1) ways.push(`runner${r}: ${xs.map(row => Math.round(row[r] ?? 0)).join(' ')} px`);
    report.push(`lawn-${n}-${w} (translation of each runner at each frame): ${ways.join(' | ')}`);
    await page.close();
  }
  console.log(`LAWN WAYS (css)\n${report.join('\n')}`);
});

/** WHAT IT COSTS: main-thread busy percent at 390 wide with the CPU 4 times slower, for 12 and 200 ferrets. */
it('measures the busy percent of the garden at 390 with the cpu 4x slower', async () => {
  const text = await readFile(FILE, 'utf8');
  const lines: string[] = [];
  for (const n of [12, 200]) {
    for (const mode of ['css running (as built)', 'reduced motion (still)', 'redrawn 60 a second (the old way)']) {
      const { html, shell } = draw0(text, n, 390, 844, false, mode.startsWith('reduced'));
      const page = await browser.newPage({ viewport: { height: 844, width: 390 } });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await cdp.send('Performance.enable');
      await page.setContent(shell(html));
      if (mode.startsWith('redrawn')) await page.evaluate((inner: string) => { setInterval(() => { (document.getElementById('root') as HTMLElement).innerHTML = inner; }, 16); }, html);
      if (mode.startsWith('reduced')) await page.evaluate(() => document.querySelector('main')?.classList.add('still'));
      await Bun.sleep(1500);
      const task = async (): Promise<number> => ((await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }).metrics.find(m => m.name === 'TaskDuration')?.value ?? 0;
      const t0 = await task();
      const w0 = Date.now();
      await Bun.sleep(8000);
      const busy = ((await task()) - t0) / ((Date.now() - w0) / 1000);
      lines.push(`n=${n} ${mode}: busy ${(busy * 100).toFixed(1)} percent of the main thread (cpu 4x slower, 8 s)`);
      await page.close();
    }
  }
  console.log(`BUSY\n${lines.join('\n')}`);
});
