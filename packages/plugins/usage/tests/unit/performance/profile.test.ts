import { describe, expect, test } from 'bun:test';
import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import type { LoopPort, WorkObserver } from '@ferretry/kernel/contract';
import { buildPerformance } from '../../../daemon/lib/performance/index.ts';

/** A kernel with a clock the test turns by hand, a loop it drives, and the host's facts as given. */
function kernel(
  over: {
    afterThrows?: boolean;
    polled?: { directory: string; reason: string; everyMs: number }[];
    counters?: { platform: string; io(): Promise<string>; stat(): Promise<string> };
  } = {},
) {
  let now = 1_000_000;
  const timers: { at: number; every?: number; fire: () => void }[] = [];
  let work: WorkObserver | undefined;
  let tick: Parameters<LoopPort['observe']>[0] | undefined;
  const stops: (() => void | Promise<void>)[] = [];
  const add = (ms: number, fire: () => void, every?: number) => {
    const timer = { at: now + ms, fire, ...(every === undefined ? {} : { every }) };
    timers.push(timer);
    return () => void timers.splice(timers.indexOf(timer) >>> 0, 1);
  };
  let ids = 0;
  return {
    ports: {
      clock: {
        nowMs: () => now,
        every: (ms: number, fire: () => void) => add(ms, fire, ms),
        after: (ms: number, fire: () => void) => {
          if (over.afterThrows) throw new Error('the clock failed');
          return add(ms, fire);
        },
      },
      loop: {
        observe: (observer: typeof tick) => {
          tick = observer;
          return () => {
            tick = undefined;
          };
        },
        observeWork: (observer: WorkObserver) => {
          work = observer;
          return () => {
            work = undefined;
          };
        },
      },
      lifecycle: { onStop: (fn: () => void | Promise<void>) => void stops.push(fn) },
      ids: { mint: () => `profile-${String(++ids)}` },
      selfCounters: over.counters ?? { platform: 'darwin', io: async () => '', stat: async () => '' },
      fileEvents: { polled: () => over.polled ?? [] },
      paths: { home: () => '/home/owner' },
    },
    listening: () => work !== undefined,
    work: () => work as WorkObserver,
    tick: (lag: number, at: number, during: readonly string[] = []) => tick?.(lag, at, () => during),
    advance: async (ms: number) => {
      const until = now + ms;
      for (;;) {
        const next = timers.filter(timer => timer.at <= until).sort((a, b) => a.at - b.at)[0];
        if (next === undefined) break;
        now = next.at;
        if (next.every === undefined) timers.splice(timers.indexOf(next), 1);
        else next.at += next.every;
        next.fire();
        await Bun.sleep(0);
      }
      now = until;
      await Bun.sleep(40);
    },
    stop: async () => void (await Promise.all(stops.map(stop => stop()))),
  };
}
const fleet = { list: async () => [{ state: 'working' }, { state: 'stopped' }] as unknown as FerretSummary[] };
const make = (host = kernel(), more: Partial<Parameters<typeof buildPerformance>[0]> = {}) => ({
  host,
  perf: buildPerformance({ kernel: host.ports as never, ferrets: fleet, version: '5.0.0-test', ...more }),
});
const finish = async (host: ReturnType<typeof kernel>, perf: ReturnType<typeof make>['perf'], id: string) => {
  await host.advance(5_000);
  const view = perf.view(id);
  if (view?.state !== 'finished') throw new Error('the profile did not finish');
  return view.report;
};

describe('the daemon profile', () => {
  test('starts at once, joins a running one, and is read by id until the window closes', async () => {
    const { host, perf } = make();
    const first = perf.start(5);
    expect(first).toMatchObject({ state: 'running', id: 'profile-1' });
    expect(perf.start(30)).toEqual(first);
    await Bun.sleep(40);
    expect(perf.view('profile-1')).toMatchObject({ state: 'running' });
    expect(perf.view('nope')).toBeUndefined();
    const report = await finish(host, perf, 'profile-1');
    expect(report).toMatchObject({
      version: 1,
      windowMs: 5_000,
      fleet: { sessions: 2, running: 1 },
      daemon: { version: '5.0.0-test', runtime: 'bun' },
    });
    expect(perf.start(5)).toMatchObject({ id: 'profile-2' });
  });

  test('hears the loop and the kernel’s work only for a window that is open, and keeps three reports', async () => {
    const { host, perf } = make();
    host.tick(500, 10_000);
    expect(host.listening()).toBe(false);
    for (let n = 1; n <= 4; n += 1) {
      perf.start(5);
      await Bun.sleep(40);
      expect(host.listening()).toBe(true);
      host.tick(0, 10_000);
      host.tick(400, 11_000, ['usage/ingest']);
      host.work().route('GET /v1/usage', 12, 200, 900);
      host.work().childStarted('git status');
      host.work().file('readFile', 3);
      const report = await finish(host, perf, `profile-${String(n)}`);
      expect(report.eventLoop).toMatchObject({ ticks: 2, stalls: [{ durationMs: 400, during: ['usage/ingest'] }] });
      expect(report.routes).toMatchObject([{ route: 'GET /v1/usage', count: 1 }]);
      expect(report.fileOperations.top[0]?.path).toBe('(path not reported)');
      expect(host.listening()).toBe(false);
    }
    expect([1, 2, 3, 4].map(n => perf.view(`profile-${String(n)}`)?.state)).toEqual([
      undefined,
      'finished',
      'finished',
      'finished',
    ]);
  });

  test('judges the idle budgets and states what it cannot see; a budget it cannot measure is left out, not passed', async () => {
    const { host, perf } = make();
    perf.start(5);
    await Bun.sleep(40);
    host.tick(450, 1_000);
    const report = await finish(host, perf, 'profile-1');
    expect(report.budgets.map(budget => [budget.name, budget.ok])).toEqual([
      ['daemon CPU', true],
      ['child processes', true],
      ['longest event-loop block', false],
      ['file operations through the daemon’s ports', true],
    ]);
    expect(report.limitations.join('\n')).toContain('no path');
    expect(report.workers).toEqual([]);
  });

  test('on Linux it carries the system calls and children’s CPU the window counted', async () => {
    let calls = 100;
    const counters = {
      platform: 'linux',
      io: async () => {
        calls += 500;
        return `syscr: ${String(calls)}\nsyscw: ${String(calls / 2)}\n`;
      },
      stat: async () => '1 (fyd) S 1 1 1 0 -1 0 0 0 0 0 1 1 0 0 20 0 1 0 1 1 1 1',
    };
    const { host, perf } = make(kernel({ counters }));
    perf.start(5);
    await Bun.sleep(40);
    const report = await finish(host, perf, 'profile-1');
    expect(report.resources.syscalls?.reads).toBeGreaterThan(0);
    expect(report.resources.cpu.childrenMs).toBe(0);
  });

  test('names the directories the host polls by shape, never by path', async () => {
    const polled = [
      { directory: '/home/owner/.claude/projects/-home-owner-secret-work', reason: 'EMFILE', everyMs: 1_000 },
    ];
    const { host, perf } = make(kernel({ polled }));
    perf.start(5);
    await Bun.sleep(40);
    const { limitations } = await finish(host, perf, 'profile-1');
    expect(limitations).toContain(
      'The file-event hub could not watch 1 directory and polls it every 1 s instead: ~/.claude/projects/<project> (EMFILE).',
    );
    expect(limitations.join('\n')).not.toContain('secret-work');
  });

  test('answers a profile that is not here with 404 profile_not_found', async () => {
    const { perf } = make();
    expect(
      await perf.routes
        .read({ params: { id: 'nope' } })
        .catch((error: { status: number; code: string }) => [error.status, error.code]),
    ).toEqual([404, 'profile_not_found']);
    expect(await perf.routes.start({ body: { seconds: 5 } })).toMatchObject({ state: 'running' });
  });
  test('a profile that fails to run leaves no window open and frees the daemon for the next one', async () => {
    const { host, perf } = make(kernel({ afterThrows: true }));
    expect(perf.start(5)).toMatchObject({ id: 'profile-1' });
    await Bun.sleep(40);
    expect(perf.view('profile-1')).toBeUndefined();
    expect(host.listening()).toBe(false);
    expect(perf.start(5)).toMatchObject({ state: 'running', id: 'profile-2' });
  });

  test('leaves the fleet out of the report when Ferrets cannot be asked', async () => {
    const { host, perf } = make(kernel(), { ferrets: { list: async () => Promise.reject(new Error('down')) } });
    perf.start(5);
    await Bun.sleep(40);
    expect('fleet' in (await finish(host, perf, 'profile-1'))).toBe(false);
  });

  test('drains the runtime’s stack samples into the open window, drops them unread between windows and survives a failing sampler', async () => {
    let drained = 0;
    let discarded = 0;
    let failing = false;
    const sampler = {
      drain: () => {
        drained += 1;
        if (failing) throw new Error('sampler gone');
        return [{ frames: [{ name: 'hot' }] }];
      },
      discard: () => {
        discarded += 1;
      },
    };
    const { host, perf } = make(kernel(), { startSampler: async () => sampler });
    perf.start(5);
    await Bun.sleep(40);
    const report = await finish(host, perf, 'profile-1');
    expect(report.cpuProfile.self[0]).toMatchObject({ frame: 'hot' });
    expect(report.limitations.join('\n')).not.toContain('no stack sampler');
    await host.advance(2_000);
    expect(discarded).toBeGreaterThan(0);
    failing = true;
    perf.start(5);
    await Bun.sleep(40);
    expect((await finish(host, perf, 'profile-2')).cpuProfile.samples).toBe(0);
    expect(drained).toBeGreaterThan(1);
  });

  test('says how little of the CPU the sampled stacks can explain when it is most of it that they cannot see', async () => {
    const { host, perf } = make(kernel(), {
      startSampler: async () => ({ drain: () => [{ frames: [{ name: 'hot' }] }], discard: () => undefined }),
    });
    perf.start(5);
    await Bun.sleep(40);
    for (const until = performance.now() + 80; performance.now() < until; ) Math.sqrt(2);
    const report = await finish(host, perf, 'profile-1');
    expect(report.limitations.find(line => line.startsWith('The sampled stacks'))).toMatch(
      /^The sampled stacks cover about \d+ ms of main-thread JavaScript, \d+% of the daemon’s \d+ ms of CPU; the rest is native work they cannot see/u,
    );
  });

  test('says so in the report when the runtime has no stack sampler', async () => {
    const { host, perf } = make(kernel(), { startSampler: async () => undefined });
    perf.start(5);
    await Bun.sleep(40);
    expect((await finish(host, perf, 'profile-1')).limitations).toContain(
      'The runtime has no stack sampler, or it has not started, so the CPU profile is empty.',
    );
  });
});
