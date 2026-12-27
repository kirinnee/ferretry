/** One chat of 20,000 made-up messages in the real app on a real daemon: opening, a new row, scrolling up. */
import { setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld } from './bad-network/world.ts';
import { recordsOf } from './old-chats.ts';

setDefaultTimeout(1_300_000);
const F = '`'.repeat(3);
const text = (n: number): string => {
  const line = `C0-${String(n).padStart(5, '0')} · Some made-up words about the work, number ${n}.`;
  const k = n % 14;
  if (k === 1 && process.env.TABLES !== '0') return `${line}\n\n| Name | Number | State |\n|---|---:|---|\n| a | ${n} | **done** |\n| b | 2 | open |`;
  if (k === 5) return `${line}\n\n${F}ts\nexport const row = { id: ${n} };\nconsole.log(row);\n${F}`;
  if (k === 9) return `${line}\n\n- one **bold** word\n- two with a [link](https://example.com)\n  - deeper`;
  if (k === 11) return `${line}\n\n## A heading\n\n${'More made-up words. '.repeat(14)}`;
  return line;
};
const say = (value: unknown): void => console.log(`BOX ${process.env.WHO} ${JSON.stringify(value)}`);
/** The baton: two builds on one server take turns, so only one of them works at a time. */
const BATON = process.env.BATON ?? '';
const me = process.env.WHO ?? '';
const ring = (process.env.RING ?? '').split(',');
const at = ring.indexOf(me);
const before = ring[(at + ring.length - 1) % ring.length] ?? '';
const drop = (name: string): void => { mkdirSync(BATON, { recursive: true }); writeFileSync(`${BATON}/${name}`, ''); };
const waitFor = async (name: string): Promise<void> => {
  const until = Date.now() + 420_000;
  while (!existsSync(`${BATON}/${name}`)) { if (Date.now() > until) { console.log(`BATON LOST ${me} waited for ${name}`); return; } await Bun.sleep(100); }
};
const mid = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? -1;
test('20,000 messages', async () => {
  const world = await startWorld({ board: false, daemonBinary: process.env.FY_FACE_FYD ?? '', seed: 11, talk: true });
  try {
    const talk = world.talk!.transcript;
    const file = talk.file();
    appendFileSync(file, recordsOf({ id: 'C0', lines: Array.from({ length: 20_000 }, (_, n) => ({ by: n % 6 === 0 ? ('person' as const) : ('agent' as const), text: text(n + 1) })), title: 'huge' }, basename(file, '.jsonl')));
    const phone = await world.phone();
    for (const wide of (process.env.WIDES ?? '1280,390').split(',').map(Number)) {
      const context = wide === 390 ? phone.context : await phone.context.browser()!.newContext({ serviceWorkers: 'allow', viewport: { height: 800, width: 1280 } });
      const page: Page = wide === 390 ? phone.page : await context.newPage();
      const target = await world.pairTarget();
      await page.goto(target.url);
      await page.evaluate(fragment => void (window.location.hash = fragment), target.fragment);
      await pageSettled(page, 60_000);
      await page.getByRole('button', { name: 'Connect' }).click();
      const offer = page.locator('[data-first-passkey-offer]');
      await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 90_000 });
      if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
      await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
      await page.addInitScript(() => {
        const w = window as unknown as { gaps: number[]; tasks: number[] };
        w.gaps = []; w.tasks = [];
        new PerformanceObserver(list => void w.tasks.push(...list.getEntries().map(one => one.duration))).observe({ buffered: true, type: 'longtask' });
        let last = performance.now();
        const tick = (): void => { const now = performance.now(); w.gaps.push(now - last); last = now; requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
      });
      const got: Record<string, number[]> = { load: [], newRow: [], open: [], openLong: [], rows: [], scrollLate: [], scrollLong: [], scrollMax: [], scrollP95: [] };
      const put = (key: string, value: number): void => void (got[key] ??= []).push(value);
      let extra = 20_000;
      const cdp = await context.newCDPSession(page);
      await cdp.send('Performance.enable');
      const meters = async (): Promise<Record<string, number>> => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(one => [one.name, one.value]));
      const spent = async (what: string, work: () => Promise<void>): Promise<void> => {
        const before = await meters();
        await work();
        const after = await meters();
        for (const [name, key] of [['Script', 'ScriptDuration'], ['Layout', 'LayoutDuration'], ['Style', 'RecalcStyleDuration']] as const) put(what + name, ((after[key] ?? 0) - (before[key] ?? 0)) * 1000);
        for (const [name, key] of [['Layouts', 'LayoutCount'], ['Styles', 'RecalcStyleCount']] as const) put(what + name, (after[key] ?? 0) - (before[key] ?? 0));
      };
      const turns = Number(process.env.TURNS ?? 6);
      drop(`${wide}-ready-${me}`);
      for (const one of ring) await waitFor(`${wide}-ready-${one}`);
      for (let turn = 0; turn < turns; turn += 1) {
        if (at === 0) { if (turn > 0) await waitFor(`${wide}-${before}-${turn - 1}`); } else await waitFor(`${wide}-${before}-${turn}`);
        await page.waitForTimeout(1000);
        put('load', Number(readFileSync('/proc/loadavg', 'utf8').split(' ')[0]));
        const from = performance.now();
        await page.goto(chatUrl(world));
        await page.locator('[data-transcript-kind]', { hasText: extra === 20_000 ? 'C0-20000' : `C0-${extra}` }).first().waitFor({ timeout: 90_000 });
        put('open', performance.now() - from);
        await page.waitForTimeout(2500);
        if (turn === 0) say(await page.evaluate(() => {
          const out: string[] = [];
          for (let q: Element | null = document.querySelector('.dh-doc'); q !== null && q !== document.body; q = q.parentElement) { const s = getComputedStyle(q); out.push(`${q.tagName.toLowerCase()}.${String(q.className).split(' ')[0]} border ${s.borderLeftWidth} ${s.borderLeftStyle} overflow ${s.overflowX}`); }
          return out.slice(0, 9);
        }));
        put('openLong', await page.evaluate(() => (window as unknown as { tasks: number[] }).tasks.reduce((a, b) => a + b, 0)));
        for (let n = 0; n < 4; n += 1) {
          extra += 1;
          const words = `C0-${extra}`;
          const seen = page.evaluate(async mark => {
            for (;;) {
              if ([...document.querySelectorAll('[data-transcript-kind]')].slice(-3).some(one => (one.textContent ?? '').includes(mark))) return performance.timeOrigin + performance.now();
              await new Promise(done => requestAnimationFrame(done));
            }
          }, words);
          const began = performance.timeOrigin + performance.now();
          talk.append([text(extra)]);
          put('newRow', (await seen) - began);
          await page.waitForTimeout(400);
        }
        await page.evaluate(() => { const w = window as unknown as { gaps: number[]; tasks: number[] }; w.gaps.length = 0; w.tasks.length = 0; });
        await page.mouse.move(wide / 2, 400);
        if (turn === turns - 1) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.start'); }
        await spent('scroll', async () => {
          const count = (): Promise<number> => page.evaluate(() => document.querySelectorAll('[data-transcript-kind]').length);
          const start = await count();
          const began = performance.now();
          const more = Number(process.env.MORE ?? 240);
          let now = start;
          let firstOlder = -1;
          let wheels = 0;
          while (now < start + more && performance.now() - began < 30_000) {
            for (let n = 0; n < 5; n += 1) { await page.mouse.wheel(0, -700); await page.waitForTimeout(30); wheels += 1; }
            now = await count();
            if (firstOlder < 0 && now > start) firstOlder = performance.now() - began;
          }
          put('reachMs', performance.now() - began); put('firstOlderMs', firstOlder); put('wheels', wheels); put('rowsStart', start); put('rowsReached', now);
          await page.waitForTimeout(600);
        });
        if (turn === turns - 1) {
          const { profile } = await cdp.send('Profiler.stop');
          const self = new Map<string, number>();
          const by = new Map(profile.nodes.map(one => [one.id, one]));
          (profile.samples ?? []).forEach((id, at) => { const node = by.get(id); if (node === undefined) return; const where = `${node.callFrame.functionName || '(anonymous)'} ${node.callFrame.url.split('/').at(-1) ?? ''}:${node.callFrame.lineNumber}:${node.callFrame.columnNumber}`; self.set(where, (self.get(where) ?? 0) + (profile.timeDeltas?.[at] ?? 0) / 1000); });
          for (const [where, ms] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log(`TOP ${process.env.WHO} ${wide} ${ms.toFixed(0)} ms ${where}`);
        }
        const s = await page.evaluate(() => { const w = window as unknown as { gaps: number[]; tasks: number[] }; const a = [...w.gaps].sort((x, y) => x - y); return { frames: a.length, late: a.filter(x => x > 34).length, long: w.tasks.reduce((x, y) => x + y, 0), max: a.at(-1) ?? 0, p95: a[Math.floor(a.length * 0.95)] ?? 0, rows: document.querySelectorAll('[data-transcript-kind]').length }; });
        put('frames', s.frames); put('scrollLate', s.late); put('scrollLong', s.long); put('scrollMax', s.max); put('scrollP95', s.p95); put('rows', s.rows);
        await page.goto('about:blank');
        drop(`${wide}-${me}-${turn}`);
      }
      for (const [key, xs] of Object.entries(got)) console.log(`RAW ${me} ${wide} ${key} ${xs.map(x => x.toFixed(0)).join(' ')}`);
      for (const [key, xs] of Object.entries(got)) console.log(`LONG ${process.env.WHO} ${wide} ${key}: middle ${mid(xs).toFixed(0)} low ${Math.min(...xs).toFixed(0)} high ${Math.max(...xs).toFixed(0)} n ${xs.length}`);
    }
    await phone.context.close();
  } finally {
    await world.stop();
  }
});
