import { describe, expect, test } from 'bun:test';
import type { BusRequestId, HostedProgramFactory } from '../../../contract/bus/index.ts';
import type { Manifest } from '../../../manifest/types.ts';
import { hostedAtBoot } from '../../../host/hosted/lib/boot.ts';
import { runHostedChild } from '../../../host/hosted/lib/child.ts';
import { type HostedKind, hostedKindForWord } from '../../../host/hosted/lib/kinds.ts';
import { HOSTED_ENVIRONMENT, planLaunch } from '../../../host/hosted/lib/launch.ts';
import type { DrivenClock } from '../../../testing/clock.ts';
import { BUILD, clockAt, FakeSpawn, settle, type Started } from './rig.ts';

const WORK = hostedKindForWord('work') as HostedKind;
const { idleMs, startMs } = WORK.onDemand as NonNullable<HostedKind['onDemand']>;

/** The real process end with a program of two methods: `echo` answers at once, `slow` when the test says so. */
function program(slow: Promise<void>): HostedProgramFactory {
  return {
    word: 'work',
    build: async () => ({
      methods: { echo: { effect: 'read' }, slow: { effect: 'read' } },
      handlers: {
        echo: async body => ({ ok: true, value: body }),
        slow: async () => {
          await slow;
          return { ok: true, value: 'late' };
        },
      },
      stop: async () => undefined,
    }),
  } as unknown as HostedProgramFactory;
}

function rig(behave?: (started: Started, clock: DrivenClock) => void, serving: () => boolean = () => true) {
  const clock = clockAt();
  let finish!: () => void;
  const slow = new Promise<void>(resolve => (finish = resolve));
  const spawn = new FakeSpawn(started => {
    if (behave !== undefined) return behave(started, clock);
    void runHostedChild({
      identity: started.plan.env[HOSTED_ENVIRONMENT],
      link: started.link,
      clock,
      say: () => undefined,
      program: program(slow),
    }).then(code => started.exit(code));
  });
  const warned: string[] = [];
  const booted = hostedAtBoot(
    {
      spawn,
      planner: (kind, environment) => async launched =>
        planLaunch({
          kind,
          launched,
          executable: ['/fyd'],
          product: 'fyd',
          platform: 'linux',
          userManager: false,
          environment: { PATH: '/bin', ...environment },
        }),
      build: BUILD,
      transcriptRoots: [],
      makeFolder: async () => undefined,
    },
    [{ id: 'projects', tail: { entry: 'tail/hosted.ts', hosts: 'work' } } as Manifest],
    '/home/x',
    clock,
    { warn: sentence => warned.push(sentence) },
    { read: async <T>(fn: (scope: never) => T | Promise<T>) => await fn({} as never) },
    serving,
  );
  const peer = booted.registry.portFor('projects' as never).peer('work');
  if (peer === undefined) throw new Error('the owner got no peer');
  let asked = 0;
  const call = (method: string, body: unknown = 1): Promise<unknown> => {
    asked += 1;
    return peer.call(`r${asked}` as BusRequestId, method as never, body as never);
  };
  /** The clock moves in beat-sized steps, so the beats answer and the process is not taken for a hung one. */
  const pass = async (ms: number): Promise<void> => {
    for (let left = ms; left > 0; left -= 500) {
      await clock.advance(Math.min(500, left));
      await settle(2);
    }
  };
  return { booted, spawn, warned, call, pass, finish: () => finish(), clock };
}

describe('a hosted process that runs only while it is used', () => {
  test('the boot starts nothing; the first call does, calls at once share the one start, and all are answered', async () => {
    const r = rig();
    r.booted.start();
    await settle();
    expect(r.spawn.starts).toHaveLength(0);

    const answers = await Promise.all([r.call('echo', 'a'), r.call('echo', 'b'), r.call('echo', 'c')]);

    expect(answers).toEqual([
      { ok: true, value: 'a' },
      { ok: true, value: 'b' },
      { ok: true, value: 'c' },
    ]);
    expect(r.spawn.starts).toHaveLength(1);
    expect(r.spawn.starts[0]?.plan.argv).toEqual(['/fyd', 'work']);
  }, 10_000);

  test('it ends when nobody has asked for the idle time, uncounted and unsaid, and the next call starts it again', async () => {
    const r = rig();
    r.booted.start();
    await r.call('echo');
    await r.pass(idleMs - 1_000);
    expect(r.spawn.starts[0]?.killed()).toBe(false);
    // Asked again: the time counts from here.
    await r.call('echo');
    await r.pass(idleMs - 1_000);
    expect(r.spawn.starts[0]?.killed()).toBe(false);

    await r.pass(2_000);
    await settle(8);
    expect(r.spawn.starts[0]?.killed()).toBe(true);
    expect(r.booted.lines()).toEqual([]);
    expect(r.warned).toEqual([]);

    expect(await r.call('echo', 'again')).toEqual({ ok: true, value: 'again' });
    expect(r.spawn.starts).toHaveLength(2);
  }, 20_000);

  test('a call still being answered keeps it, however long it takes', async () => {
    const r = rig();
    r.booted.start();
    await r.call('echo');
    const late = r.call('slow');
    await r.pass(idleMs * 2);
    expect(r.spawn.starts[0]?.killed()).toBe(false);
    r.finish();
    expect(await late).toEqual({ ok: true, value: 'late' });
  }, 30_000);

  test('a call that comes while it is just ending waits for the next one', async () => {
    const r = rig();
    r.booted.start();
    await r.call('echo');
    await r.clock.advance(idleMs);
    expect(await r.call('echo', 'close')).toEqual({ ok: true, value: 'close' });
    expect(r.spawn.starts.length).toBeLessThanOrEqual(2);
  }, 10_000);

  test('one that dies at once does not hold the caller: closed, said to the owner, and parked after the third time', async () => {
    const r = rig(started => void settle(2).then(() => started.exit(1)));
    r.booted.start();
    expect(await r.call('echo')).toMatchObject({ ok: false, error: { code: 'closed' } });
    expect(r.booted.lines()).toMatchObject([{ plugin: 'projects', state: 'warn' }]);
    expect(await r.call('echo')).toMatchObject({ ok: false, error: { code: 'closed' } });
    for (const wait of [1_000, 2_000]) {
      await r.clock.advance(wait);
      await settle(8);
    }
    expect(await r.call('echo')).toMatchObject({ ok: false, error: { code: 'parked' } });
    expect(r.booted.lines()).toMatchObject([{ state: 'fail', name: 'long work beside the daemon (fyd work)' }]);
    expect(r.warned.at(-1)).toContain('a project shows only part of its files');
  }, 10_000);

  test('one that never says hello lets the caller go after the start time', async () => {
    const r = rig(() => undefined);
    r.booted.start();
    const answer = r.call('echo');
    await settle();
    await r.clock.advance(startMs);
    expect(await answer).toMatchObject({ ok: false, error: { code: 'closed' } });
  }, 10_000);

  test('nobody starts it before the boot is over, after the daemon stops, or while its owner does not serve', async () => {
    let serving = false;
    const r = rig(undefined, () => serving);
    expect(await r.call('echo')).toMatchObject({ ok: false });
    r.booted.start();
    await settle();
    expect(await r.call('echo')).toMatchObject({ ok: false });
    expect(r.spawn.starts).toHaveLength(0);

    serving = true;
    r.booted.reconcile();
    expect(await r.call('echo')).toMatchObject({ ok: true });
    await r.booted.stop();
    expect(r.spawn.starts[0]?.killed()).toBe(true);
    expect(await r.call('echo')).toMatchObject({ ok: false });
    expect(r.spawn.starts).toHaveLength(1);
  }, 10_000);
});
