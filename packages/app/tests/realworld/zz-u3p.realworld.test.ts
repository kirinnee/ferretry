// THROWAWAY: what the page does between the key and the next item. Never to be joined.
import { it, setDefaultTimeout } from 'bun:test';
import { visualScene } from '../support/browser/index.ts';
setDefaultTimeout(240_000);
const scene = visualScene({ entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'U3P' });
const say = (line: string) => process.stdout.write(`U3P ${line}\n`);
const look = 'theme=studio-light&style=paint&palette=watercolour&mode=light';
for (const from of ['ferret', 'inbox'] as const)
  it(`profile ${from}`, () => scene.open({ width: 390, height: 844, scheme: 'light' as const }, async (page, run) => {
    await run.goto(from === 'ferret' ? `/d/ws/ferrets?u3=ferret&${look}` : `/d/ws/agenda?u3=inbox&${look}`); await page.waitForTimeout(2500);
    await (from === 'ferret' ? page.locator('[data-ferret-row="zoe"], [data-ferret="zoe"], a[href*="/zoe"]').first() : page.locator('[data-ask="A1"] button').first()).click(); await page.waitForTimeout(1500);
    const cdp = await page.context().newCDPSession(page); await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
    const field = page.locator('[data-ask-page] .fy-composer-input-layer :is(textarea, .fy-live-editor), .fy-composer:visible .fy-composer-input-layer :is(textarea, .fy-live-editor)').last();
    await page.evaluate(() => { const seen: number[] = []; (window as any).__long = seen; new PerformanceObserver(l => { for (const e of l.getEntries()) seen.push(Math.round(e.duration)); }).observe({ entryTypes: ['longtask'] }); });
    for (let n = 0; n < 2; n += 1) {
      await field.click(); await page.keyboard.type('Green, and the handle too.', { delay: 15 }); await page.waitForTimeout(1200);
      await page.evaluate(() => { (window as any).__long.length = 0; });
      await cdp.send('Profiler.start'); await page.keyboard.press('Control+Enter'); await page.waitForTimeout(350);
      const { profile } = await cdp.send('Profiler.stop');
      const nodes = new Map(profile.nodes.map(each => [each.id, each])); const up = new Map<number, number>(); for (const each of profile.nodes) for (const c of each.children ?? []) up.set(c, each.id);
      const name = (id: number) => { const f = nodes.get(id)!.callFrame; return `${f.functionName || '?'}:${f.lineNumber}`; };
      const self = new Map<string, number>(); const all = new Map<string, number>(); let busy = 0;
      profile.samples!.forEach((id, i) => { const t = (profile.timeDeltas![i + 1] ?? 0) / 1000; const own = name(id); if (/^\((idle|program|root)\)/.test(own)) return; busy += t; self.set(own, (self.get(own) ?? 0) + t); const on = new Set<string>(); for (let at: number | undefined = id; at !== undefined; at = up.get(at)) on.add(name(at)); for (const each of on) all.set(each, (all.get(each) ?? 0) + t); });
      const top = (m: Map<string, number>, k: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, k).map(([w, t]) => `${w} ${t.toFixed(1)}`).join(' | ');
      say(`${from} ${n} busy ${busy.toFixed(0)} long ${JSON.stringify(await page.evaluate(() => (window as any).__long))}`); say(`${from} ${n} SELF ${top(self, 40)}`); say(`${from} ${n} ALL ${top(all, 110)}`);
      await page.waitForTimeout(600);
    }
  }));
