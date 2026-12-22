import { beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = new URL('./fixtures/project-setup-scene.tsx', import.meta.url).pathname;
const MACHINE = `fy_daemon_${'c'.repeat(43)}`;
let origin = '';
const sceneHost = visualScene({ entry: scene, server: true });
beforeAll(() => {
  origin = sceneHost.origin();
});

interface Node {
  id: number;
  callFrame: { functionName: string; url: string };
  hitCount?: number;
  children?: number[];
}
interface Prof {
  nodes: Node[];
  samples: number[];
  timeDeltas: number[];
}

describe('profile', () => {
  it('profiles three loads', async () => {
    const browser = await sharedChromium();
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    for (let round = 0; round < 3; round += 1) {
      const tab = await context.newPage();
      const cdp = await context.newCDPSession(tab);
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
      await cdp.send('Profiler.start');
      const reqs: { url: string; status: number; start: number; end: number; wait: number; cache: string }[] = [];
      const t0 = performance.now();
      tab.on('requestfinished', async request => {
        const response = await request.response();
        const t = request.timing();
        const h = response ? await response.allHeaders() : {};
        reqs.push({
          url: request.url(),
          status: response?.status() ?? 0,
          start: performance.now() - t0,
          end: performance.now() - t0,
          wait: t.responseStart - t.requestStart,
          cache: h['cache-control'] ?? '',
        });
      });
      await tab.goto(`${origin}/d/${MACHINE}/onboarding/setup?phase=daemon&journey=add-daemon`);
      const gotoMs0 = 0;
      const gotoMs = Math.round(performance.now() - t0);
      const { profile } = (await cdp.send('Profiler.stop')) as unknown as { profile: Prof };
      const byId = new Map(profile.nodes.map(n => [n.id, n]));
      const self = new Map<string, number>();
      const byFn = new Map<string, number>();
      profile.samples.forEach((id, i) => {
        const n = byId.get(id);
        const dt = (profile.timeDeltas[i] ?? 0) / 1000;
        const url = n?.callFrame.url ?? '';
        const key = url === '' ? `(${n?.callFrame.functionName})` : url.replace(origin, '').replace(/\?.*$/, '');
        self.set(key, (self.get(key) ?? 0) + dt);
        const fn = `${n?.callFrame.functionName || '(anon)'} @ ${key}`;
        byFn.set(fn, (byFn.get(fn) ?? 0) + dt);
      });
      const top = (m: Map<string, number>, k: number) =>
        [...m.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, k)
          .map(([a, b]) => `${Math.round(b)}ms ${a}`);
      const total = [...self.values()].reduce((a, b) => a + b, 0);
      const longtasks = await tab.evaluate(
        () =>
          new Promise<string>(resolve => {
            const out: string[] = [];
            const po = new PerformanceObserver(list => {
              for (const e of list.getEntries()) out.push(`${Math.round(e.startTime)}+${Math.round(e.duration)}`);
            });
            try {
              po.observe({ type: 'longtask', buffered: true });
            } catch {
              /* none */
            }
            setTimeout(() => resolve(out.join(' ')), 50);
          }),
      );
      const nav = await tab.evaluate(() => {
        const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
        return `dcl=${Math.round(n.domContentLoadedEventEnd)} load=${Math.round(n.loadEventEnd)}`;
      });
      const statuses = new Map<string, number>();
      for (const r of reqs) {
        const k = `${r.status} ${r.cache.slice(0, 40)} ${r.url.includes('node_modules/.vite') ? 'dep' : r.url.includes('/@fs') || r.url.includes('/src/') ? 'src' : 'other'}`;
        statuses.set(k, (statuses.get(k) ?? 0) + 1);
      }
      const waits = reqs
        .map(r => r.wait)
        .filter(w => w >= 0)
        .sort((a, b) => a - b);
      const buckets = new Map<number, number>();
      for (const r of reqs) buckets.set(Math.floor(r.end / 250), (buckets.get(Math.floor(r.end / 250)) ?? 0) + 1);
      console.error(
        `REQS round=${round} count=${reqs.length} waitMedian=${Math.round(waits[Math.floor(waits.length / 2)] ?? 0)}ms waitP90=${Math.round(waits[Math.floor(waits.length * 0.9)] ?? 0)}ms waitMax=${Math.round(waits.at(-1) ?? 0)}ms byKind=${JSON.stringify([...statuses])} finishedPer250ms=${JSON.stringify([...buckets].sort((a, b) => a[0] - b[0]))}`,
      );
      console.error(
        `PROFILE round=${round} goto=${gotoMs}ms ${nav} samples-total=${Math.round(total)}ms longtasks[start+dur]=${longtasks}`,
      );
      console.error(`PROFILE-SCRIPTS round=${round}\n  ${top(self, 14).join('\n  ')}`);
      console.error(`PROFILE-FUNCS round=${round}\n  ${top(byFn, 12).join('\n  ')}`);
      await tab.close();
    }
    await context.close();
  });
});
