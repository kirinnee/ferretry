// THROWAWAY: pictures and frames. Never to be joined.
import { it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Page } from 'playwright-core';
import { visualScene } from '../support/browser/index.ts';
setDefaultTimeout(240_000);
const scene = visualScene({ entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'U3' });
const DIR = process.env.U3_OUT!;
const say = (line: string) => process.stdout.write(`U3 ${line}\n`);
const look = 'theme=studio-light&style=paint&palette=watercolour&mode=light';
const shot = (page: Page, name: string) => page.screenshot({ path: `${DIR}/${name}.jpg`, type: 'jpeg', quality: 70 });
/** Every drawn frame from now on: which item stands there, and how many bubbles of the owner the chat holds. */
const watch = (page: Page) => page.evaluate(() => {
  const log: [number, string, string][] = []; const t0 = performance.now(); (window as any).__log = log; (window as any).__t0 = t0;
  const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (...a: any[]) { const at = performance.now() - t0; const r = (put as any).apply(this, a); if (a[0]?.itemId || a[0]?.request) { log.push([Math.round(at), 'STORE', this.name]); this.transaction.addEventListener('complete', () => log.push([Math.round(performance.now() - t0), 'STORED', ''])); } return r; };
  addEventListener('keydown', e => { if ((e as KeyboardEvent).key === "Enter") log.push([Math.round(performance.now() - t0), 'KEY', '']); }, true);
  addEventListener('click', e => { if ((e.target as Element)?.closest?.('[data-composer-send]')) log.push([Math.round(performance.now() - t0), 'KEY', '']); }, true);
  const tick = () => {
    const item = document.querySelector('[data-ask-page]')?.getAttribute('data-ask') ?? (document.querySelector('[data-asks-page]') ? 'INBOX' : 'CHAT');
    const text = document.body.innerText; const words = ['Why a new pump', 'Green, and the handle', 'Put it in the sun'].filter(w => text.includes(w)).join('+');
    const last = log.findLast(l => !/^[KES]/.test(l[1])); if (!last || last[1] !== item || last[2] !== words) log.push([Math.round(performance.now() - t0), item, words]);
    requestAnimationFrame(tick);
  }; tick();
});
const WORDS = ['Why a new pump and not a repair?', 'Green, and the handle too.', 'Put it in the sun, please.'];
const marks: number[] = [];
const sheet = async (page: Page, name: string, title: string, cells: { data: string; said: string }[], w: number, cols: number) => {
  const other = await page.context().newPage();
  await other.setViewportSize({ width: cols * (w + 12) + 24, height: 600 });
  await other.setContent(`<body style="margin:12px;font:15px sans-serif;background:#fff"><h2 style="margin:0 0 8px">${title}</h2><div style="display:grid;grid-template-columns:repeat(${cols},${w}px);gap:12px">${cells.map(c => `<div><b>${c.said}</b><img style="width:${w}px;border:1px solid #999" src="data:image/jpeg;base64,${c.data}"></div>`).join('')}</div></body>`);
  await other.waitForTimeout(400); await other.screenshot({ path: `${DIR}/${name}.jpg`, type: 'jpeg', quality: 72, fullPage: true }); await other.close();
};
const film = async (page: Page, name: string, run: () => Promise<void>) => {
  const cdp = await page.context().newCDPSession(page); const frames: { at: number; data: string }[] = [];
  cdp.on('Page.screencastFrame', f => { frames.push({ at: (f.metadata.timestamp ?? 0) * 1000, data: f.data }); void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }); });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, everyNthFrame: 1, maxWidth: 900, maxHeight: 900 });
  await run(); await page.waitForTimeout(400); await cdp.send('Page.stopScreencast');
  mkdirSync(`${DIR}/${name}`, { recursive: true });
  frames.forEach((f, i) => writeFileSync(`${DIR}/${name}/${String(i).padStart(4, '0')}-${Math.round(f.at - frames[0]!.at)}.jpg`, Buffer.from(f.data, 'base64')));
  say(`${name} frames ${frames.length}`);
  const wide = name.endsWith('1280'); const cells: { data: string; said: string }[] = [];
  for (const [n, mark] of marks.entries()) {
    const before = frames.filter(f => f.at <= mark).at(-1); if (before) cells.push({ data: before.data, said: `${n + 1}: at the press` });
    const after: typeof frames = []; for (const f of frames.filter(f => f.at > mark && f.at < mark + 900)) if (f.data !== after.at(-1)?.data) after.push(f);
    const want = wide ? 2 : 4; const pick = after.length <= want ? after : Array.from({ length: want }, (_, i) => after[Math.round((i * (after.length - 1)) / (want - 1))]!);
    for (const f of pick) cells.push({ data: f.data, said: `${n + 1}: +${Math.round(f.at - mark)} ms` });
  }
  if (!wide) { const mark = marks[0]!; const before = frames.filter(f => f.at <= mark).at(-1)!; const after: typeof frames = []; for (const f of frames.filter(f => f.at > mark && f.at < mark + 700)) if (f.data !== after.at(-1)?.data) after.push(f);
    await sheet(page, `one-${name}`, `${name}: every drawn frame of ONE press`, [{ data: before.data, said: 'at the press' }, ...after.slice(0, 9).map(f => ({ data: f.data, said: `+${Math.round(f.at - mark)} ms` }))], 250, 5); }
  await sheet(page, `sheet-${name}`, `${name}: Enter on three items`, cells, wide ? 560 : 250, wide ? 3 : 5);
  const store = process.env.PLAYWRIGHT_BROWSERS_PATH ?? `${process.env.HOME}/.cache/ms-playwright`; let tool: string | undefined; try { tool = (await import('node:fs')).readdirSync(store).find(d => d.startsWith('ffmpeg')); } catch {} say(`ffmpeg ${store} ${tool}`);
  if (tool) { const p = Bun.spawn([`${store}/${tool}/ffmpeg-linux`, '-loglevel', 'error', '-f', 'image2pipe', '-avioflags', 'direct', '-c:v', 'mjpeg', '-r', '25', '-i', 'pipe:0', '-y', '-an', '-r', '25', '-c:v', 'vp8', '-b:v', '1M', '-deadline', 'realtime', `${DIR}/${name}.webm`], { stdin: 'pipe', stderr: 'pipe' });
    const end = frames.at(-1)!.at; let i = 0; for (let t = frames[0]!.at; t <= end; t += 40) { while (i + 1 < frames.length && frames[i + 1]!.at <= t) i += 1; p.stdin.write(Buffer.from(frames[i]!.data, 'base64')); }
    await p.stdin.end(); say(`film rc ${await p.exited} ${(await new Response(p.stderr).text()).slice(0, 200)}`); }
  marks.length = 0;
};
const field = (page: Page) => page.locator('[data-ask-page] .fy-composer-input-layer :is(textarea, .fy-live-editor), .fy-composer:visible .fy-composer-input-layer :is(textarea, .fy-live-editor)').last();
for (const width of [390, 1280]) for (const from of ['ferret', 'inbox'] as const)
  it(`time ${from} ${width}`, () => scene.open({ width, height: 844, scheme: 'light' as const }, async (page, run) => {
    const times: number[] = []; const drawn: string[] = [];
    for (let round = 0; round < 4; round += 1) {
      await page.context().newPage().then(p => p.close());
      await run.goto(from === 'ferret' ? `/d/ws/ferrets?u3=ferret&${look}&r=${round}` : `/d/ws/agenda?u3=inbox&${look}&r=${round}`);
      await page.waitForTimeout(2500);
      const press = from === 'ferret' ? page.locator('[data-ferret-row="zoe"], [data-ferret="zoe"], a[href*="/zoe"]').first() : page.locator('[data-ask="A1"] button').first();
      await press.click({ timeout: 8000 }); await page.waitForTimeout(1500); await watch(page);
      for (const words of WORDS) { await field(page).click(); await page.keyboard.type(words, { delay: 15 }); await page.waitForTimeout(900); await page.keyboard.press('Control+Enter'); await page.waitForTimeout(1100); }
      const log = (await page.evaluate(() => (window as any).__log)) as [number, string, string][];
      for (const [i, l] of log.entries()) if (l[1] === 'KEY') { const was = log.slice(0, i).findLast(e => !/^(KEY|STORE)/.test(e[1]))?.[1]; const next = log.slice(i).find(e => !/^(KEY|STORE)/.test(e[1]) && e[1] !== was); times.push(next === undefined ? -1 : next[0] - l[0]); }
      if (round === 0) drawn.push(JSON.stringify(log));
      await page.waitForTimeout(3000); await page.evaluate(() => { sessionStorage.clear(); localStorage.clear(); });
    }
    say(`TIME ${from} ${width} key to next: ${times.join(' ')}`); say(`time log ${drawn[0]?.slice(0, 700)}`); say(`time errors ${JSON.stringify(run.errors).slice(0, 300)}`);
  }));
for (const width of [390, 1280]) {
  const size = { width, height: width === 390 ? 844 : 860, scheme: 'light' as const };
  for (const from of ['ferret', 'inbox'] as const)
    it(`${from} ${width}`, () => scene.open(size, async (page, run) => {
      await run.goto(from === 'ferret' ? `/d/ws/ferrets?u3=ferret&${look}` : `/d/ws/agenda?u3=inbox&${look}`);
      await page.waitForTimeout(2500); await shot(page, `${from}-${width}-0-list`);
      const press = from === 'ferret' ? page.locator('[data-ferret-row="zoe"], [data-ferret="zoe"], a[href*="/zoe"]').first() : page.locator('[data-ask="A1"] button').first();
      say(`${from} ${width} row ${await press.count()}`);
      await press.click(); await page.waitForTimeout(1500);
      say(`${from} ${width} opened ${new URL(page.url()).pathname}`);
      await shot(page, `${from}-${width}-1-item`);
      await watch(page);
      await film(page, `film-${from}-${width}`, async () => {
        for (const words of WORDS) {
          await field(page).click(); await page.keyboard.type(words, { delay: 15 }); await page.waitForTimeout(700);
          marks.push(Date.now());
          
          await page.keyboard.press('Control+Enter');
          await page.waitForTimeout(900);
        }
      });
      say(`${from} ${width} log ${JSON.stringify(await page.evaluate(() => (window as any).__log))}`);
      await page.waitForTimeout(2500); await shot(page, `${from}-${width}-3-end`);
      say(`${from} ${width} end ${new URL(page.url()).pathname}`);
      for (const tab of from === 'inbox' ? ['Needs you', 'Updates', 'Later', 'Done'] : []) {
        const t = page.locator('[data-asks-page]').getByText(tab, { exact: false }).first(); if (await t.count() === 0) { say(`no tab ${tab}`); continue; }
        await t.click({ timeout: 3000 }).catch(() => say(`tab ${tab} not pressed`)); await page.waitForTimeout(500);
        say(`${width} tab ${tab}: ${JSON.stringify(await page.locator('[data-asks-page] [data-ask]').evaluateAll(all => all.map(e => e.getAttribute('data-ask'))))}`);
      }
      if (from === 'ferret') { const n = page.locator('[data-agenda-line]'); if (await n.count()) { await n.first().click(); await page.waitForTimeout(900); await shot(page, `${from}-${width}-4-own-list`); } }
      say(`errors ${JSON.stringify(run.errors).slice(0, 400)}`);
    }));
  it(`open in chat ${width}`, () => scene.open(size, async (page, run) => {
    await run.goto(`/d/ws/agenda?u3=inbox&${look}`); await page.waitForTimeout(2500);
    await page.locator('[data-ask="A1"] button').first().click(); await page.waitForTimeout(1200);
    await page.locator('[data-ask-in-chat]').first().click(); await page.waitForTimeout(1500); await shot(page, `inchat-${width}-1`);
    say(`inchat ${width} at ${new URL(page.url()).pathname} subject ${await page.locator('[data-chat-subject]').count()}`);
    await field(page).click(); await page.keyboard.type(WORDS[0]!); await page.waitForTimeout(300);
    await page.locator('[data-composer-send]:visible').last().click(); await page.waitForTimeout(300); await shot(page, `inchat-${width}-2-sent`);
    say(`inchat ${width} after subject ${await page.locator('[data-chat-subject]').count()}`);
    await page.goBack(); await page.waitForTimeout(1200); await shot(page, `inchat-${width}-3-back`); say(`back ${new URL(page.url()).pathname}`);
  }));
}
