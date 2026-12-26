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
  if (k === 1) return `${line}\n\n| Name | Number | State |\n|---|---:|---|\n| a | ${n} | **done** |\n| b | 2 | open |`;
  if (k === 5) return `${line}\n\n${F}ts\nexport const row = { id: ${n} };\nconsole.log(row);\n${F}`;
  if (k === 9) return `${line}\n\n- one **bold** word\n- two with a [link](https://example.com)\n  - deeper`;
  if (k === 11) return `${line}\n\n## A heading\n\n${'More made-up words. '.repeat(14)}`;
  return line;
};
const say = (value: unknown): void => console.log(`BOX ${process.env.WHO} ${JSON.stringify(value)}`);
/** The baton: two builds on one server take turns, so only one of them works at a time. */
const BATON = process.env.BATON ?? '';
const me = process.env.WHO ?? '';
const first = process.env.FIRST ?? 'live';
const other = me === 'live' ? 'new' : 'live';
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
      await waitFor(`${wide}-ready-${other}`);
      for (let turn = 0; turn < turns; turn += 1) {
        if (me === first) { if (turn > 0) await waitFor(`${wide}-${other}-${turn - 1}`); } else await waitFor(`${wide}-${other}-${turn}`);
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
        const look = () => page.evaluate(() => {
          const box = document.querySelector('.fy-transcript') as HTMLElement;
          const top = box.getBoundingClientRect().top;
          const rows = [...document.querySelectorAll<HTMLElement>('[data-transcript-kind]')];
          const name = (one: HTMLElement): string => /C0-(\d+)/u.exec(one.textContent ?? '')?.[1] ?? '?';
          const seen = rows.filter(one => one.getBoundingClientRect().bottom > top + 1);
          const places: Record<string, number> = {};
          for (const one of seen.slice(0, 24)) places[name(one)] = Math.round(one.getBoundingClientRect().top - top);
          return { height: box.scrollHeight, places, rows: rows.length, scroll: Math.round(box.scrollTop), top: seen[0] === undefined ? '-' : name(seen[0]), first: rows[0] === undefined ? '-' : name(rows[0]) };
        });
        await page.mouse.move(wide / 2, 400);
        const one = await look();
        const heights = await page.evaluate(() => { const all = [...document.querySelectorAll<HTMLElement>('[data-transcript-kind]')].map(x => Math.round(x.getBoundingClientRect().height)); return { last14: all.slice(-14), first14: all.slice(0, 14), sum: all.reduce((a, b) => a + b, 0) }; });
        console.log(`WINDOW ${me} ${wide} ${turn} rows ${one.rows} height ${one.height} scroll ${one.scroll} first ${one.first} ${JSON.stringify(heights)}`);
        if (turn % 2 === 0) {
          let before = one;
          for (let n = 0; n < 26; n += 1) {
            await page.mouse.wheel(0, -700);
            await page.waitForTimeout(350);
            const after = await look();
            const shared = Object.keys(before.places).filter(key => key !== '?' && after.places[key] !== undefined);
            const moved = shared.map(key => after.places[key]! - before.places[key]!);
            console.log(`STEP ${me} ${wide} ${turn} ${n} scroll ${before.scroll}>${after.scroll} height ${before.height}>${after.height} rows ${before.rows}>${after.rows} top ${before.top}>${after.top} moved ${moved.length === 0 ? '-' : `${Math.min(...moved)}..${Math.max(...moved)}`}`);
            before = after;
          }
        } else {
          await page.evaluate(() => {
            const w = window as unknown as { film: string[] }; w.film = [];
            const box = document.querySelector('.fy-transcript') as HTMLElement; const began = performance.now(); let last = '';
            const tick = (): void => { const now = `${Math.round(box.scrollTop)} ${box.scrollHeight} ${document.querySelectorAll('[data-transcript-kind]').length}`; if (now !== last) w.film.push(`${Math.round(performance.now() - began)}ms ${now}`); last = now; if (performance.now() - began < 9000) requestAnimationFrame(tick); };
            requestAnimationFrame(tick);
          });
          for (let n = 0; n < 60; n += 1) { await page.mouse.wheel(0, -700); await page.waitForTimeout(30); }
          await page.waitForTimeout(5000);
          const film = await page.evaluate(() => (window as unknown as { film: string[] }).film);
          let rows = ''; let at = 0;
          for (const line of film) { const parts = line.split(' '); if (parts[3] !== rows || at % 6 === 0 || parts[1] === '0') console.log(`FILM ${me} ${wide} ${turn} ${line}`); rows = parts[3] ?? ''; at += 1; }
        }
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
