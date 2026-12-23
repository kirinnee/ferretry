/**
 * SCRATCH, not for merge: what the wide ferret column costs. One page, the real app over the invented machine, 200 rows,
 * 1280 wide. The SAME page is switched between looks by one style element: a = as landed, b = fully opaque column,
 * c = Paint without paper (no tiles, no hills), then a again (a2: the control). Order turns every round. Per look: warm-up
 * scroll, then 200 frames of 40px (down and back). Numbers: Chrome's own processor time of the page's process and of the
 * drawing process (SystemInfo.getProcessInfo) per frame, plus frame gaps from rAF (p95, long frames over 33.5 ms).
 *   FY_SPEED_MODE light|dark   FY_SPEED_RATE cpu slowdown (default 6)   FY_SPEED_ROUNDS (default 10)   FY_SPEED_OUT jsonl
 */
import { it, setDefaultTimeout } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(900_000);
const here = new URL('./fixtures/', import.meta.url).pathname;
const scene = visualScene({ entry: join(here, 'zz-paint-scene.tsx'), shots: 'COLSPEED' });
const MODE = process.env.FY_SPEED_MODE === 'dark' ? 'dark' : 'light';
const RATE = Number(process.env.FY_SPEED_RATE ?? '6');
const ROUNDS = Number(process.env.FY_SPEED_ROUNDS ?? '10');
const OUT = process.env.FY_SPEED_OUT ?? '';
const LOOKS: Record<string, string> = {
  base1:
    ":root[data-style='paint'] .fy-sbar__session[data-sbar-needs-you]:not([aria-current]){background-image:none !important}",
  cur: '',
  v1: ":root[data-style='paint'] .fy-sbar__session[data-sbar-needs-you]:not([aria-current]){background-image:linear-gradient(90deg, color-mix(in srgb, var(--warn) 85%, transparent), transparent),linear-gradient(94deg, color-mix(in srgb, var(--warn-bg) 62%, var(--surface)) 0%, color-mix(in srgb, var(--warn-bg) 50%, var(--surface)) 90%, color-mix(in srgb, var(--warn-bg) 28%, transparent) 100%) !important;background-size:5px 80%,100% 80% !important;background-position:0 50%,0 50% !important}",
  v2: ":root[data-style='paint'] .fy-sbar__session[data-sbar-needs-you]:not([aria-current]){background-image:linear-gradient(var(--warn),var(--warn)) !important;background-color:color-mix(in srgb, var(--warn-bg) 62%, var(--surface)) !important;background-size:5px 80% !important;background-position:0 50% !important}",
  base2:
    ":root[data-style='paint'] .fy-sbar__session[data-sbar-needs-you]:not([aria-current]){background-image:none !important}",
};
const ORDER = ['base1', 'cur', 'v1', 'v2', 'base2'];
const median = (xs: number[]): number => {
  const s = [...xs].sort((p, q) => p - q);
  return s.length === 0 ? Number.NaN : (s[Math.floor((s.length - 1) / 2)] as number);
};
const r2 = (n: number): number => Math.round(n * 100) / 100;

it(`the wide column, ${MODE}, cpu x${RATE}`, async () => {
  const browser = await sharedChromium();
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    colorScheme: MODE,
  });
  const page = await ctx.newPage();
  await page.goto(`${scene.origin()}/d/ws/ferrets?style=paint&palette=watercolour&mode=${MODE}&rows=200`);
  await page.waitForSelector('[data-sbar-session]', { timeout: 60_000 });
  await page.waitForSelector('[data-sbar-needs-you]', { timeout: 30_000 });
  await page.waitForTimeout(1500);
  await settled(page, { within: 60_000 });
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' });
  await page.evaluate(() => {
    const s = document.createElement('style');
    s.id = 'look';
    document.head.append(s);
    const row = document.querySelector('[data-sbar-session]');
    let el: HTMLElement | null = row instanceof HTMLElement ? row.parentElement : null;
    while (el !== null && el !== document.body) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 4) break;
      el = el.parentElement;
    }
    el?.setAttribute('data-speed-scroller', '1');
  });
  const info = await page.evaluate(() => {
    const el = document.querySelector('[data-speed-scroller]') as HTMLElement | null;
    return {
      rows: document.querySelectorAll('[data-sbar-session]').length,
      needs: document.querySelectorAll('[data-sbar-needs-you]').length,
      max: el === null ? -1 : el.scrollHeight - el.clientHeight,
      drawerBg: getComputedStyle(document.querySelector('.fy-drawer') as Element).backgroundColor,
    };
  });
  console.log(`COLSPEED setup ${JSON.stringify(info)}`);
  if (info.max < 1000) throw new Error(`the list does not scroll: ${JSON.stringify(info)}`);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
  const bcdp = await (
    browser as unknown as {
      newBrowserCDPSession(): Promise<{
        send(m: string): Promise<{ processInfo: { type: string; cpuTime: number }[] }>;
      }>;
    }
  ).newBrowserCDPSession();
  const cpu = async () => {
    const { processInfo } = await bcdp.send('SystemInfo.getProcessInfo');
    const t = (type: string) => processInfo.filter(p => p.type === type).reduce((a, p) => a + p.cpuTime, 0);
    return { renderer: t('renderer'), gpu: t('GPU') };
  };
  const scroll = (frames: number) =>
    page.evaluate(async n => {
      const el = document.querySelector('[data-speed-scroller]') as HTMLElement;
      const max = el.scrollHeight - el.clientHeight;
      el.scrollTop = 0;
      let dir = 1;
      const gaps: number[] = [];
      let last = 0;
      for (let i = 0; i < n; i += 1) {
        await new Promise<void>(done =>
          requestAnimationFrame(t => {
            if (last > 0) gaps.push(t - last);
            last = t;
            done();
          }),
        );
        const next = el.scrollTop + dir * 40;
        if (next >= max) dir = -1;
        if (next <= 0) dir = 1;
        el.scrollTop = Math.max(0, Math.min(max, next));
      }
      return gaps;
    }, frames);
  const rows: Record<string, { page: number[]; draw: number[]; p95: number[]; long: number[] }> = {};
  for (const k of Object.keys(LOOKS)) rows[k] = { page: [], draw: [], p95: [], long: [] };
  for (let r = 0; r < ROUNDS; r += 1) {
    const order = [...ORDER.slice(r % 5), ...ORDER.slice(0, r % 5)];
    for (const look of order) {
      await page.evaluate(css => {
        (document.getElementById('look') as HTMLStyleElement).textContent = css;
      }, LOOKS[look] as string);
      await scroll(3);
      await scroll(60);
      const before = await cpu();
      const gaps = await scroll(200);
      const after = await cpu();
      const s = [...gaps].sort((p, q) => p - q);
      const row = rows[look] as (typeof rows)[string];
      row.page.push(((after.renderer - before.renderer) * 1000) / 200);
      row.draw.push(((after.gpu - before.gpu) * 1000) / 200);
      row.p95.push(s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)] ?? Number.NaN);
      row.long.push(gaps.filter(g => g > 33.5).length);
    }
  }
  const m = (k: string, f: 'page' | 'draw' | 'p95' | 'long') => median((rows[k] as (typeof rows)[string])[f]);
  const total = (k: string) => m(k, 'page') + m(k, 'draw');
  const line = {
    mode: MODE,
    rate: RATE,
    rounds: ROUNDS,
    perFrameMs: Object.fromEntries(
      ORDER.map(k => [
        k,
        {
          page: r2(m(k, 'page')),
          draw: r2(m(k, 'draw')),
          total: r2(total(k)),
          p95gap: r2(m(k, 'p95')),
          longFrames: (rows[k] as (typeof rows)[string]).long.reduce((a, b) => a + b, 0),
        },
      ]),
    ),
    control_base2_minus_base1: r2(total('base2') - total('base1')),
    cur_minus_base: r2(total('cur') - (total('base1') + total('base2')) / 2),
    v1_minus_base: r2(total('v1') - (total('base1') + total('base2')) / 2),
    v2_minus_base: r2(total('v2') - (total('base1') + total('base2')) / 2),
    raw: rows,
  };
  console.log(`COLSPEED ${JSON.stringify({ ...line, raw: undefined })}`);
  if (OUT !== '') appendFileSync(OUT, `${JSON.stringify(line)}\n`);
  await ctx.close();
});
