import { describe, expect, test } from 'bun:test';
import { BUS_LIMITS, type BusRequestId, type HostedProgramFactory } from '../../../contract/bus/index.ts';
import { TREE_GIT_READS } from '../../../contract/index.ts';
import type { Manifest } from '../../../manifest/types.ts';
import { hostedAtBoot } from '../../../host/hosted/lib/boot.ts';
import { runHostedChild } from '../../../host/hosted/lib/child.ts';
import { type HostedKind, hostedKindForWord } from '../../../host/hosted/lib/kinds.ts';
import { HOSTED_ENVIRONMENT, planLaunch } from '../../../host/hosted/lib/launch.ts';
import { OnDemandHost } from '../../../host/hosted/lib/on-demand.ts';
import { decodePlaces, noWorkFolders, READING_ENVIRONMENT } from '../../../host/hosted/lib/reading.ts';
import type { DrivenClock } from '../../../testing/clock.ts';
import { BUILD, clockAt, FakeSpawn, settle, type Started } from './rig.ts';

const WORK = hostedKindForWord('work') as HostedKind;
const { idleMs, startMs } = WORK.onDemand as NonNullable<HostedKind['onDemand']>;

/** The real process end with a program of two methods: `echo` answers at once, `slow` never. */
function program(slow: Promise<void>): HostedProgramFactory {
  return {
    word: 'work',
    build: async () => ({
      methods: { echo: { effect: 'read' }, slow: { effect: 'read' } },
      handlers: {
        echo: async (body: unknown) => ({ ok: true, value: body }),
        slow: async () => {
          await slow;
          return { ok: true, value: 'late' };
        },
      },
      stop: async () => undefined,
    }),
  } as unknown as HostedProgramFactory;
}

function rig(
  behave?: (started: Started, clock: DrivenClock) => void,
  serving: () => boolean = () => true,
  permissions?: Manifest['permissions'],
) {
  const clock = clockAt();
  const slow = new Promise<void>(() => undefined);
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
      tools: { XDG_CONFIG_HOME: '/home/me/.config' },
      makeFolder: async () => undefined,
    },
    [{ id: 'projects', tail: { entry: 'tail/hosted.ts', hosts: 'work' }, permissions } as Manifest],
    '/home/x',
    clock,
    { warn: sentence => warned.push(sentence) },
    { read: async <T>(fn: (scope: never) => T | Promise<T>) => await fn({} as never) },
    serving,
    { ownerHome: '/home/me', worktrees: '/home/x-worktrees', privateFiles: ['state/a/b'] },
  );
  const peer = booted.registry.portFor('projects' as never).peer('work');
  if (peer === undefined) throw new Error('the owner got no peer');
  let asked = 0;
  const call = (method: string, body: unknown = 1): Promise<unknown> => {
    asked += 1;
    return peer.call(
      `r${asked}` as BusRequestId,
      method as never,
      body as never,
      {
        deadlineMs: BUS_LIMITS.maxDeadlineMs,
      } as never,
    );
  };
  /** The clock moves in beat-sized steps, so the beats answer and the process is not taken for a hung one. */
  const pass = async (ms: number): Promise<void> => {
    for (let left = ms; left > 0; left -= 500) {
      await clock.advance(Math.min(500, left));
      await settle(2);
    }
  };
  return { booted, spawn, warned, call, pass, clock };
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

  test('the idle time counts from the end of a call, not from its start', async () => {
    const r = rig();
    r.booted.start();
    await r.call('echo');
    const late = r.call('slow');
    // The call is on its way before the clock moves.
    await settle();
    await r.pass(BUS_LIMITS.maxDeadlineMs);
    expect(await late).toMatchObject({ ok: false, error: { code: 'timeout' } });
    await r.pass(idleMs - 1_000);
    expect(r.spawn.starts[0]?.killed()).toBe(false);
    await r.pass(2_000);
    expect(r.spawn.starts[0]?.killed()).toBe(true);
  }, 30_000);

  test('a stop of an idle process that fails is said, not left as a failure nobody sees', async () => {
    const clock = clockAt();
    const said: string[] = [];
    const supervisor = {
      status: () => ({ state: 'up' }),
      start: async () => undefined,
      stop: async () => {
        throw new Error('operation not permitted');
      },
      peer: () => undefined,
    } as unknown as ConstructorParameters<typeof OnDemandHost>[0];
    const host = new OnDemandHost(supervisor, clock, { idleMs, startMs }, error => said.push(String(error)));
    host.allow();
    host.moved('up');
    await clock.advance(idleMs);
    await settle();
    expect(said).toEqual(['Error: operation not permitted']);
  });

  test('a stop that fails while it is ending by itself is in the log, in a sentence that names it', async () => {
    const r = rig();
    // A process that closes its pipe, does not go, and cannot be ended.
    const start = r.spawn.start.bind(r.spawn);
    r.spawn.start = async plan => ({
      ...(await start(plan)),
      exited: new Promise<never>(() => undefined),
      kill: () => {
        throw new Error('operation not permitted');
      },
    });
    r.booted.start();
    await r.call('echo');
    await r.pass(idleMs - 500);
    r.spawn.starts[0]?.link.close();
    await settle();

    await r.clock.advance(500);
    await settle();

    expect(r.warned).toEqual(['the Work host could not stop cleanly: Error: operation not permitted']);
  }, 10_000);

  test('places that cannot be read are none at all', () => {
    for (const text of [undefined, '', '{', 'null', '{"plugin":"projects"}'])
      expect(decodePlaces(text)).toBeUndefined();
  });

  test('a process that reads named folders has no ferret’s work folder', () => {
    expect(noWorkFolders()).toBeUndefined();
  });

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

  test('it is told the places to judge folders by only when its owner may read them itself, and never on the command line', async () => {
    const reading: Manifest['permissions'] = { roots: ['imports'], spawn: ['git'], readOnlySpawn: TREE_GIT_READS };
    const told = async (permissions?: Manifest['permissions']) => {
      const r = rig(undefined, undefined, permissions);
      r.booted.start();
      await r.call('echo');
      expect(r.spawn.starts[0]?.plan.argv).toEqual(['/fyd', 'work']);
      return r.spawn.starts[0]?.plan.env;
    };

    const env = await told(reading);
    expect(decodePlaces(env?.[READING_ENVIRONMENT])).toEqual({
      plugin: 'projects',
      home: '/home/x',
      ownerHome: '/home/me',
      worktrees: '/home/x-worktrees',
      privateFiles: ['state/a/b'],
    });
    expect(env?.XDG_CONFIG_HOME).toBe('/home/me/.config');
    for (const less of [
      undefined,
      { ...reading, roots: [] },
      { ...reading, spawn: [] },
      { ...reading, readOnlySpawn: TREE_GIT_READS.slice(1) },
    ]) {
      const without = await told(less);
      expect(without?.[READING_ENVIRONMENT]).toBeUndefined();
      expect(without?.XDG_CONFIG_HOME).toBeUndefined();
    }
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
