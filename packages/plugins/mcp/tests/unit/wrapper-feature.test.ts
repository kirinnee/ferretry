import { describe, expect, test } from 'bun:test';
import type { JobSpec } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  EMPTY_MCP_WRAPPER_GRANTS,
  MCP_WRAPPER_SWEEP_MS,
  McpFerretsBehind,
  McpSignInChanged,
  type McpWrapperGrantsFile,
} from '../../contract/index.ts';
import { wrappersFeature, type WrappersKeep } from '../../daemon/features/wrappers/index.ts';
import { credentialDigest, upstreamDigest } from '../../daemon/lib/wrapper/digest.ts';
import type { WrapperLaunch } from '../../daemon/lib/wrapper/launch.ts';
import { FakeClock, FakeLauncher, settle } from '../support/wrapper-fakes.ts';

/** Fake values only, built at run time. */
const credentialOf = (n: number): string => String(n).padStart(43, 'k');
const URL_A = 'https://a.example.test/mcp';

interface Options {
  readonly saved?: McpWrapperGrantsFile | 'damaged';
  readonly running?: readonly string[];
  readonly bound?: ReadonlyMap<string, ReadonlySet<string>>;
  readonly failList?: boolean;
  readonly failBound?: boolean;
  readonly unresolved?: boolean;
  /** The gateway is switched off (`enabled: false`). */
  readonly off?: boolean;
  refused?: boolean;
  write?: () => Promise<void>;
}

function rig(options: Options = {}) {
  const clock = new FakeClock();
  const launcher = new FakeLauncher();
  const jobs: JobSpec[] = [];
  const published: Array<{ event: { name: string }; payload: unknown }> = [];
  const warned: string[] = [];
  const written: unknown[] = [];
  let stop: (() => void) | undefined;
  let issued = 0;
  const kernel = {
    clock: {
      nowMs: () => clock.nowMs(),
      after: (delayMs: number, fn: () => void) => clock.after(delayMs, fn),
    },
    hosted: {},
    log: { warn: (line: string) => void warned.push(line) },
    spawn: {},
    config: { file: () => undefined },
    lifecycle: {
      onStop: (fn: () => void) => {
        stop = fn;
      },
    },
    events: { publish: (event: { name: string }, payload: unknown) => void published.push({ event, payload }) },
    state: {
      read: async () => (options.saved === 'damaged' ? { ok: false } : { ok: true, value: options.saved ?? undefined }),
      write: async (_def: unknown, value: unknown) => {
        written.push(value);
        await options.write?.();
      },
    },
    jobs: { add: (job: JobSpec) => void jobs.push(job) },
  };
  const feature = wrappersFeature({
    kernel: kernel as never,
    oauth: {
      renewAhead: async () => undefined,
      signInRequired: async () => (options.refused === true ? 'Sign in again.' : undefined),
      accessExpiry: async () => undefined,
    } as never,
    vault: { mintedValue: async () => 'fake-token-a' } as never,
    execPath: '/bin/fyd',
    credential: () => credentialOf(++issued),
    launcher,
    enabled: () => options.off !== true,
  });
  const running = options.running ?? ['f1', 'f2'];
  const keep: WrappersKeep = {
    running: async () => {
      if (options.failList === true) throw new Error('ferrets down');
      return running.map(id => ({
        id,
        launchId: credentialDigest(id),
        subject: { ferret: id, harness: 'claude-code', folder: `/w/${id}` } as never,
      }));
    },
    wrappedBy: async subject => {
      if (options.failBound === true) throw new Error('catalog down');
      if (options.off === true) return undefined;
      return options.bound?.get(String(subject.ferret)) ?? new Set(['a']);
    },
    resolve: async server =>
      options.unresolved === true || server === 'gone' ? undefined : { url: URL_A, access: `ACCESS_${server}` },
  };
  const sweep = async (): Promise<void> => {
    await jobs[0]?.run({} as never);
    await settle();
  };
  return { feature, keep, launcher, clock, jobs, published, warned, written, sweep, stop: () => stop?.() };
}

const behindEvents = (published: ReturnType<typeof rig>['published']) =>
  published.filter(entry => entry.event === McpFerretsBehind).map(entry => entry.payload);

const ask = async (feature: ReturnType<typeof rig>['feature'], ferret: string, server = 'a') => {
  const attempt = 'test';
  feature.wrappers.revokeGrant(server, ferret);
  const url = await feature.wrappers.endpoint({ server, url: URL_A, access: `ACCESS_${server}`, ferret, attempt });
  feature.wrappers.commit(ferret, attempt, credentialDigest(ferret));
  return url;
};

describe('staged relaunch lifecycle', () => {
  const subject = { ferret: 'f1', harness: 'claude-code', folder: '/w/f1' } as never;
  const nextId = credentialDigest('next');

  async function staged() {
    const t = rig({ running: ['f1'] });
    let current: readonly WrapperLaunch[] = [
      { id: 'f1', subject, launchId: credentialDigest('f1'), launchedAt: 999_999 },
    ];
    t.feature.keep({ ...t.keep, running: async () => current });
    await ask(t.feature, 'f1');
    const attempt = await t.feature.launch.preparing!(subject);
    await t.feature.launch.endpoint({ server: 'a', url: URL_A, access: 'ACCESS_a' as never, ferret: 'f1', attempt });
    t.feature.launch.launched!('f1', new Set(['a']), attempt);
    return {
      ...t,
      current: (next: readonly WrapperLaunch[]) => {
        current = next;
      },
    };
  }

  // Suspend each awaited boundary, including the announcements on either side and the ledger drain.
  const boundaries = [
    'pending-running',
    'pending-bound',
    'running',
    'resolve',
    'bound',
    'ledger',
    'affected-running',
    'affected-bound',
  ] as const;
  for (const boundary of boundaries) {
    for (const change of ['commit', 'prepare', 'promote'] as const) {
      test(`${change} at sweep await ${boundary} preserves the committed grant`, async () => {
        const options: Options = { running: ['f1', 'f2'] };
        const t = rig(options);
        const other = { ferret: 'f2', harness: 'claude-code', folder: '/w/f2' } as never;
        let current: readonly WrapperLaunch[] = [
          { id: 'f1', subject, launchId: credentialDigest('f1'), launchedAt: 999_999 },
          { id: 'f2', subject: other, launchId: credentialDigest('f2'), launchedAt: 999_999 },
        ];
        t.feature.keep({ ...t.keep, running: async () => current });
        await ask(t.feature, 'f1');
        const prepare = async (who: 'f1' | 'f2') => {
          const attempt = await t.feature.launch.preparing!(who === 'f1' ? subject : other);
          await t.feature.launch.endpoint({
            server: 'a',
            url: URL_A,
            access: 'ACCESS_a' as never,
            ferret: who,
            attempt,
          });
          t.feature.launch.launched!(who, new Set(['a']), attempt);
        };
        await prepare('f1');
        await prepare('f2');
        // A missed f2 commit gives this sweep both a ledger drain and a final announcement.
        current = [
          current[0]!,
          { id: 'f2', subject: other, launchId: credentialDigest('other-next'), launchedAt: 1_000_001 },
        ];
        await t.clock.advance(2 * MCP_WRAPPER_SWEEP_MS);
        t.feature.keep({
          ...t.keep,
          running: async () => {
            throw new Error('temporarily unreadable');
          },
        });
        t.feature.signInFinished('a');
        await settle();

        let reached!: () => void;
        let release!: () => void;
        const reading = new Promise<void>(resolve => {
          reached = resolve;
        });
        const held = new Promise<void>(resolve => {
          release = resolve;
        });
        let paused = false;
        let runningReads = 0;
        let boundReads = 0;
        const pause = async (at: string) => {
          if (paused || at !== boundary) return;
          paused = true;
          reached();
          await held;
        };
        const runningSites = ['pending-running', 'running', 'affected-running'];
        const boundSites = ['pending-bound', 'bound', 'affected-bound'];
        t.feature.keep({
          ...t.keep,
          running: async () => {
            const captured = current;
            await pause(runningSites[runningReads++] ?? 'later');
            return captured;
          },
          wrappedBy: async launch => {
            // boundOf reads both ferrets concurrently; pause once per batch on f1.
            if (launch.ferret === 'f1') await pause(boundSites[boundReads++] ?? 'later');
            return new Set(['a']);
          },
          resolve: async () => {
            await pause('resolve');
            return { url: URL_A, access: 'ACCESS_a' };
          },
        });
        options.write = async () => {
          await pause('ledger');
        };
        const sweeping = t.sweep();
        await reading;
        // The intervening operation uses fresh reads and cannot be held by our one-shot gate.
        t.feature.keep({ ...t.keep, running: async () => current });
        if (change === 'prepare') await prepare('f1');
        current = [{ id: 'f1', subject, launchId: nextId, launchedAt: t.clock.nowMs() + 1 }, current[1]!];
        if (change === 'promote') {
          // The commit hook was missed; another sweep proves and promotes the durable receipt.
          // Release the store only: that sweep's settled() otherwise joins this sweep's held write.
          if (boundary === 'ledger') release();
          await t.sweep();
        } else {
          const committed = t.feature.committed('f1');
          if (boundary === 'ledger') release();
          await committed;
        }
        const committedDigest = t.feature.wrappers
          .grants()
          .find(grant => grant.ferret === 'f1' && grant.launchId === nextId)!.digest;
        release();
        await sweeping;
        expect(
          t.feature.wrappers
            .grants()
            .filter(grant => grant.ferret === 'f1')
            .map(grant => [grant.digest, grant.launchId]),
        ).toEqual([[committedDigest, nextId]]);
        t.stop();
      });
    }
  }

  test('the real stopped subscriber ends the old pane grant and preserves the staged credential through commit', async () => {
    const t = await staged();
    const prepared = t.feature.wrappers.grants()[1]!.digest;
    t.current([]);
    await t.feature.ferretChanged({ ferret: 'f1', state: 'stopped' });
    expect(t.feature.wrappers.grants().map(grant => grant.digest)).toEqual([prepared]);
    t.current([{ id: 'f1', subject, launchId: nextId, launchedAt: 1_000_001 }]);
    await t.feature.committed('f1');
    expect(t.feature.wrappers.snapshot().grants.map(grant => grant.grantDigest)).toEqual([prepared]);
    // A queued notification about the old pane must not cut off the already committed replacement.
    await t.feature.ferretChanged({ ferret: 'f1', state: 'stopped' });
    expect(t.feature.wrappers.grants().map(grant => grant.digest)).toEqual([prepared]);
    await t.feature.ferretChanged({ ferret: 'f1', state: 'working' });
    await t.feature.ferretChanged({ ferret: 'f1', gone: true });
    expect(t.feature.wrappers.grants()).toEqual([]);
  });

  test('a slow launch keeps its pending grant across sweeps, and a missed commit is reconciled before expiry', async () => {
    const t = await staged();
    const prepared = t.feature.wrappers.grants()[1]!.digest;
    await t.clock.advance(2 * MCP_WRAPPER_SWEEP_MS);
    await t.sweep();
    expect(t.feature.wrappers.grants().map(grant => grant.digest)).toContain(prepared);
    t.current([{ id: 'f1', subject, launchId: nextId, launchedAt: 1_000_001 }]);
    await t.sweep();
    expect(t.feature.wrappers.grants().map(grant => [grant.digest, grant.launchId])).toEqual([[prepared, nextId]]);
  });

  test('a commit during sweep reads cannot revoke the same digest after its launch identity changes', async () => {
    const t = await staged();
    const prepared = t.feature.wrappers.grants()[1]!.digest;
    await t.clock.advance(2 * MCP_WRAPPER_SWEEP_MS);
    let read!: () => void;
    let release!: () => void;
    const reading = new Promise<void>(resolve => {
      read = resolve;
    });
    t.feature.keep({
      ...t.keep,
      running: async () => [{ id: 'f1', subject, launchId: credentialDigest('f1') }],
      wrappedBy: async () => {
        read();
        await new Promise<void>(resolve => {
          release = resolve;
        });
        return new Set();
      },
    });
    const sweeping = t.sweep();
    await reading;
    t.feature.keep({
      ...t.keep,
      running: async () => [{ id: 'f1', subject, launchId: nextId, launchedAt: 1_000_001 }],
    });
    await t.feature.committed('f1');
    release();
    await sweeping;
    expect(t.feature.wrappers.grants().map(grant => [grant.digest, grant.launchId])).toEqual([[prepared, nextId]]);
  });

  test('an attempt that never commits expires at the fixed five-minute bound', async () => {
    const t = await staged();
    const old = t.feature.wrappers.grants()[0]!.digest;
    await t.clock.advance(5 * 60_000 - 1);
    await t.sweep();
    expect(t.feature.wrappers.grants()).toHaveLength(2);
    await t.clock.advance(1);
    await t.sweep();
    expect(t.feature.wrappers.grants().map(grant => grant.digest)).toEqual([old]);
  });
});

test('only a matching durable launch commit replaces and persists the prepared grants', async () => {
  const t = rig({ running: ['f1'] });
  const subject = { ferret: 'f1', harness: 'claude-code', folder: '/w/f1' } as never;
  let current: readonly WrapperLaunch[] = [{ id: 'f1', subject, launchId: 'old', launchedAt: 999_999 }];
  t.feature.keep({ ...t.keep, running: async () => current });
  await ask(t.feature, 'f1');
  const attempt = await t.feature.launch.preparing!(subject);
  await t.feature.launch.endpoint({ server: 'a', url: URL_A, access: 'ACCESS_a' as never, ferret: 'f1', attempt });
  t.feature.launch.launched!('f1', new Set(['a']), attempt);
  t.feature.launch.launched!('f1', new Set(['a']));
  expect(t.feature.wrappers.grants()).toHaveLength(2);
  await t.feature.committed('missing');
  await t.feature.committed('f1');
  expect(t.feature.wrappers.grants()).toHaveLength(2);
  current = [{ id: 'f1', subject, launchId: 'b'.repeat(64), launchedAt: 1_000_001 }];
  await t.feature.committed('f1');
  expect(t.feature.wrappers.grants()).toHaveLength(1);
  expect(t.feature.wrappers.snapshot().grants[0]?.launchId).toBe('b'.repeat(64));
  expect(t.launcher.processes[0]!.ofType('revoke')).toHaveLength(1);
  await t.feature.committed('f1');
  expect(t.feature.wrappers.grants()).toHaveLength(1);
  const cold = rig();
  await cold.feature.launch.preparing!(subject);
  await cold.feature.committed('f1');
});

test('a server omitted by preparation never becomes a committed holder, and its running ferret is caught up', async () => {
  const t = rig({ running: ['f1'] });
  const subject = { ferret: 'f1', harness: 'claude-code', folder: '/w/f1' } as never;
  let current: readonly WrapperLaunch[] = [{ id: 'f1', subject, launchId: 'old', launchedAt: 999_999 }];
  t.feature.keep({ ...t.keep, running: async () => current });
  const attempt = await t.feature.launch.preparing!(subject);
  t.launcher.failWith = new Error('cannot start');
  expect(
    await t.feature.launch.endpoint({ server: 'a', url: URL_A, access: 'ACCESS_a' as never, ferret: 'f1', attempt }),
  ).toBeUndefined();
  t.feature.launch.launched!('f1', new Set(), attempt);
  current = [{ id: 'f1', subject, launchId: 'b'.repeat(64), launchedAt: 1_000_001 }];
  await t.feature.committed('f1');
  expect(t.feature.wrappers.snapshot().grants).toEqual([]);
  expect(behindEvents(t.published)).toEqual([{ server: 'a', reason: 'moved', ferrets: ['f1'] }]);
});

describe('the sweep', () => {
  test('a server whose upstream binding changed ends the old grant even when its name still binds', async () => {
    const t = rig({ running: ['f1'] });
    t.feature.keep({
      ...t.keep,
      resolve: async () => ({ url: 'https://replacement.example.test/mcp', access: 'NEW_ACCESS' }),
    });
    await ask(t.feature, 'f1');
    await t.clock.advance(MCP_WRAPPER_SWEEP_MS);
    await t.sweep();
    expect(t.feature.wrappers.grants()).toEqual([]);
  });

  test('an absent server ends its grant; a failed server resolution supplies no evidence to end a working grant', async () => {
    for (const fails of [false, true]) {
      const t = rig({ running: ['f1'] });
      t.feature.keep({
        ...t.keep,
        resolve: async () => {
          if (fails) throw new Error('unreadable configuration');
          return undefined;
        },
      });
      await ask(t.feature, 'f1');
      await t.clock.advance(MCP_WRAPPER_SWEEP_MS);
      await t.sweep();
      expect(t.feature.wrappers.grants()).toHaveLength(fails ? 1 : 0);
    }
  });
  test('a sweep cannot revoke a replacement grant created while it reads launch bindings', async () => {
    const t = rig({ running: ['f1'] });
    let read!: () => void;
    let release!: () => void;
    t.feature.keep({
      ...t.keep,
      wrappedBy: async () => {
        read();
        await new Promise<void>(resolve => {
          release = resolve;
        });
        return new Set();
      },
    });
    await ask(t.feature, 'f1');
    await t.clock.advance(MCP_WRAPPER_SWEEP_MS);
    const reading = new Promise<void>(resolve => {
      read = resolve;
    });
    const sweeping = t.sweep();
    await reading;
    await ask(t.feature, 'f1');
    release();
    await sweeping;
    expect(t.feature.wrappers.grants()).toHaveLength(1);
  });
  test('is a kernel job every 30 seconds', () => {
    const { jobs } = rig();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.id).toBe('mcp-wrapper-sweep');
    expect(jobs[0]?.schedule).toEqual({ every: milliseconds(MCP_WRAPPER_SWEEP_MS) });
  });

  test('ends the grant of a ferret that stopped even though its event was dropped, within the 60 second bound', async () => {
    const t = rig({ running: ['f1'] });
    t.feature.keep(t.keep);
    await ask(t.feature, 'f1');
    await ask(t.feature, 'f2');
    // f2 stopped and nobody told the wrapper: the ferret is not in the running list.
    await t.clock.advance(MCP_WRAPPER_SWEEP_MS);
    await t.sweep();
    expect(t.feature.wrappers.grants().map(grant => grant.ferret)).toEqual(['f1']);
    expect(t.launcher.processes[0]!.ofType('revoke')).toHaveLength(1);
  });

  test('ends a grant on a server the ferret’s launch no longer holds, and keeps the one it does', async () => {
    const t = rig({ running: ['f1'], bound: new Map([['f1', new Set(['a'])]]) });
    t.feature.keep(t.keep);
    await ask(t.feature, 'f1', 'a');
    await ask(t.feature, 'f1', 'b');
    await t.clock.advance(MCP_WRAPPER_SWEEP_MS);
    await t.sweep();
    expect(t.feature.wrappers.grants().map(grant => grant.server)).toEqual(['a']);
  });

  test('keeps a grant it could not check, and does nothing at all with no grants or before it is told what to check against', async () => {
    const t = rig({ running: ['f1'], failBound: true });
    await t.sweep();
    t.feature.keep(t.keep);
    await t.sweep();
    await ask(t.feature, 'f1', 'a');
    await t.clock.advance(MCP_WRAPPER_SWEEP_MS);
    await t.sweep();
    expect(t.feature.wrappers.grants()).toHaveLength(1);
  });

  test('gives a parked wrapper its one more start', async () => {
    const t = rig({ running: ['f1'] });
    t.feature.keep(t.keep);
    await ask(t.feature, 'f1');
    for (let crash = 0; crash < 3; crash++) {
      t.launcher.processes.at(-1)!.crash(1);
      await settle();
      await t.clock.advance(1_000);
    }
    expect(t.feature.wrappers.status('a')?.state).toBe('parked');
    await t.clock.advance(10 * 60_000);
    await t.sweep();
    expect(t.feature.wrappers.status('a')?.state).toBe('running');
    expect(behindEvents(t.published)).toEqual([]);
  });
});

describe('the gateway switched off', () => {
  test('a running ferret keeps the grant it was handed: the sweep ends nothing for want of a launch to compare it with', async () => {
    const t = rig({ running: ['f1'], off: true });
    t.feature.keep(t.keep);
    await ask(t.feature, 'f1');
    await t.clock.advance(MCP_WRAPPER_SWEEP_MS * 3);
    await t.sweep();
    expect(t.feature.wrappers.grants().map(grant => grant.ferret)).toEqual(['f1']);
    expect(t.launcher.processes[0]!.killed).toBe(0);
  });

  test('a ferret that ended still loses its grant, and the wrapper nobody holds any more then stops', async () => {
    const t = rig({ running: ['f1'], off: true });
    t.feature.keep(t.keep);
    await ask(t.feature, 'f1');
    await ask(t.feature, 'f2', 'b');
    await t.clock.advance(MCP_WRAPPER_SWEEP_MS);
    await t.sweep();
    // f2 is not running: its grant ends; the wrapper that held only it stops. f1's wrapper keeps serving.
    expect(t.feature.wrappers.grants().map(grant => grant.server)).toEqual(['a']);
    expect(t.launcher.processes[0]!.killed).toBe(0);
    expect(t.launcher.processes[1]!.killed).toBeGreaterThan(0);
    expect(t.feature.wrappers.status('b')).toBeUndefined();
  });

  test('with the gateway on, an idle wrapper is not stopped', async () => {
    const t = rig({ running: ['f1'] });
    t.feature.keep(t.keep);
    await ask(t.feature, 'f2');
    await t.clock.advance(MCP_WRAPPER_SWEEP_MS);
    await t.sweep();
    expect(t.feature.wrappers.grants()).toEqual([]);
    expect(t.launcher.processes[0]!.killed).toBe(0);
    expect(t.feature.wrappers.status('a')?.state).toBe('running');
  });

  test('names ferrets behind for nothing while it is off: nobody is told to restart for a server the gateway no longer carries', async () => {
    const t = rig({ running: ['f1'], off: true });
    t.feature.keep(t.keep);
    t.feature.signInFinished('a');
    await settle();
    expect(behindEvents(t.published)).toEqual([]);
  });
});

describe('boot', () => {
  test('a restart between endpoint preparation and commit names the running ferret for catch-up', async () => {
    const t = rig({ running: ['f1'] });
    t.feature.keep(t.keep);
    const subject = { ferret: 'f1', harness: 'claude-code', folder: '/w/f1' } as never;
    const attempt = await t.feature.launch.preparing!(subject);
    await t.feature.launch.endpoint({ server: 'a', url: URL_A, access: 'ACCESS_a' as never, ferret: 'f1', attempt });
    t.feature.launch.launched!('f1', new Set(['a']), attempt);
    expect(t.feature.wrappers.snapshot().grants).toEqual([]);
    const restarted = rig({ running: ['f1'], saved: t.feature.wrappers.snapshot() });
    restarted.feature.keep(restarted.keep);
    await restarted.feature.boot();
    expect(restarted.feature.wrappers.grants()).toEqual([]);
    expect(behindEvents(restarted.published)).toEqual([{ server: 'a', reason: 'moved', ferrets: ['f1'] }]);
  });
  test('a saved grant is never restored to a superseded launch or an unbound server', async () => {
    const saved: McpWrapperGrantsFile = {
      format: 1,
      ports: { a: 41000 },
      grants: [
        {
          server: 'a',
          ferret: 'f1',
          upstreamDigest: upstreamDigest(URL_A),
          grantDigest: credentialDigest(credentialOf(1)),
          grantedAt: 5,
          launchId: 'a'.repeat(64),
        } as never,
      ],
    };
    for (const launchId of ['b'.repeat(64), 'a'.repeat(64)]) {
      const t = rig({ saved, bound: new Map([['f1', new Set()]]) });
      t.feature.keep({
        ...t.keep,
        running: async () => [
          {
            id: 'f1',
            launchId,
            subject: { ferret: 'f1', harness: 'claude-code', folder: '/w/f1' } as never,
          },
        ],
      });
      await t.feature.boot();
      await settle();
      expect(t.launcher.processes).toHaveLength(0);
    }
  });
  const saved = (ferret = 'f1'): McpWrapperGrantsFile => ({
    format: 1,
    ports: { a: 40_100 },
    grants: [
      {
        server: 'a',
        upstreamDigest: upstreamDigest(URL_A),
        ferret,
        launchId: credentialDigest(ferret),
        grantDigest: credentialDigest(credentialOf(1)),
        grantedAt: 9,
      },
      {
        server: 'gone',
        upstreamDigest: upstreamDigest(URL_A),
        ferret,
        launchId: credentialDigest(ferret),
        grantDigest: credentialDigest(credentialOf(2)),
        grantedAt: 9,
      },
    ],
  });

  test('starts the wrapper a running ferret still holds on its old port with its grant and token, and saves the file again', async () => {
    const t = rig({ saved: saved() });
    t.feature.keep(t.keep);
    await t.feature.boot();
    await settle();
    expect(t.launcher.processes).toHaveLength(1);
    const process = t.launcher.processes[0]!;
    expect(process.ofType('configure')[0]?.port).toBe(40_100);
    expect(process.ofType('grant').map(grant => grant.digest)).toEqual([credentialDigest(credentialOf(1))]);
    expect(process.ofType('token')).toHaveLength(1);
    expect(t.written.length).toBeGreaterThan(0);
  });

  test('does not give back the grant of a ferret that is not running', async () => {
    const t = rig({ saved: saved('stopped-one') });
    t.feature.keep(t.keep);
    await t.feature.boot();
    await settle();
    expect(t.launcher.processes).toHaveLength(0);
    expect(t.feature.wrappers.grants()).toEqual([]);
  });

  test('a damaged grant file restores nothing and is said once; a file nobody wrote restores nothing and says nothing', async () => {
    const damaged = rig({ saved: 'damaged' });
    damaged.feature.keep(damaged.keep);
    await damaged.feature.boot();
    await settle();
    expect(damaged.launcher.processes).toHaveLength(0);
    expect(damaged.warned).toHaveLength(1);

    const none = rig({ saved: EMPTY_MCP_WRAPPER_GRANTS });
    none.feature.keep(none.keep);
    await none.feature.boot();
    expect(none.warned).toEqual([]);
  });

  test('a server nobody can resolve any more is not restarted', async () => {
    const t = rig({ saved: saved(), unresolved: true });
    t.feature.keep(t.keep);
    await t.feature.boot();
    await settle();
    expect(t.launcher.processes).toHaveLength(0);
  });

  test('when the running ferrets cannot be listed nothing is restored and the saved file is left as it was', async () => {
    const t = rig({ saved: saved(), failList: true });
    t.feature.keep(t.keep);
    await t.feature.boot();
    expect(t.launcher.processes).toHaveLength(0);
    expect(t.warned).toHaveLength(1);
    expect(t.written).toEqual([]);
  });

  test('does nothing before it is told what to check against', async () => {
    const t = rig({ saved: saved() });
    await t.feature.boot();
    expect(t.launcher.processes).toHaveLength(0);
  });

  test('a stopping daemon does not overwrite what it saved', async () => {
    const t = rig();
    t.feature.keep(t.keep);
    await ask(t.feature, 'f1');
    await settle();
    t.stop();
    const before = t.written.length;
    await ask(t.feature, 'f2');
    await settle();
    expect(t.written.length).toBe(before);
  });
});

describe('ferrets behind', () => {
  test('a pending replacement grant does not hide the running launch that still lacks this server', async () => {
    const t = rig({ running: ['f1'] });
    t.feature.keep(t.keep);
    const subject = { ferret: 'f1', harness: 'claude-code', folder: '/w/f1' } as never;
    const attempt = await t.feature.launch.preparing!(subject);
    await t.feature.launch.endpoint({ server: 'a', url: URL_A, access: 'ACCESS_a' as never, ferret: 'f1', attempt });
    t.feature.signInFinished('a');
    await settle();
    expect(behindEvents(t.published)).toEqual([{ server: 'a', reason: 'signed-in', ferrets: ['f1'] }]);
  });
  test('provider refusal survives token handover until the finished sign-in publishes catch-up', async () => {
    const options: Options = { running: ['f1'], refused: true };
    const t = rig(options);
    t.feature.keep(t.keep);
    await ask(t.feature, 'f1');
    options.refused = false;
    t.feature.signInChanged('a');
    await settle();
    t.feature.signInFinished('a');
    await settle();
    expect(behindEvents(t.published)).toEqual([{ server: 'a', reason: 'signed-in', ferrets: ['f1'] }]);
    expect(t.feature.wrappers.grants()).toHaveLength(1);
  });

  test('catch-up acknowledges only the affected ferrets whose bindings could actually be read and published', async () => {
    const options: Options = { running: ['f1', 'f2'], refused: true };
    const t = rig(options);
    await ask(t.feature, 'f1');
    await ask(t.feature, 'f2');
    t.feature.keep({
      ...t.keep,
      wrappedBy: async subject => {
        if (subject.ferret === 'f2') throw new Error('unreadable');
        return new Set(['a']);
      },
    });
    options.refused = false;
    t.feature.signInFinished('a');
    await settle();
    expect(behindEvents(t.published)).toEqual([{ server: 'a', reason: 'signed-in', ferrets: ['f1'] }]);
    expect(t.feature.wrappers.holders('a').get('f2')?.refused).toBe(true);
    t.feature.keep(t.keep);
    await t.sweep();
    expect(behindEvents(t.published).at(-1)).toEqual({ server: 'a', reason: 'signed-in', ferrets: ['f2'] });
  });

  test('explicit sign-out persists the end of every grant and the next sign-in catches up its holders', async () => {
    const t = rig({ running: ['f1'] });
    t.feature.keep(t.keep);
    await ask(t.feature, 'f1');
    await t.feature.signedOut('a', { component: 'a', signedOut: true } as never);
    await settle();
    expect(t.feature.wrappers.grants()).toEqual([]);
    expect((t.written.at(-1) as McpWrapperGrantsFile).grants).toEqual([]);
    t.feature.signInFinished('a');
    await settle();
    expect(behindEvents(t.published)).toEqual([{ server: 'a', reason: 'signed-in', ferrets: ['f1'] }]);
  });
  test('a sign-in that FINISHES names the running ferrets that carry the server and hold no grant', async () => {
    const t = rig({ running: ['f1', 'f2', 'f3'], bound: new Map([['f3', new Set(['other'])]]) });
    t.feature.keep(t.keep);
    await ask(t.feature, 'f1');
    t.feature.signInFinished('a');
    await settle();
    expect(behindEvents(t.published)).toEqual([{ server: 'a', reason: 'signed-in', ferrets: ['f2'] }]);
    expect(t.published.some(entry => entry.event === McpSignInChanged)).toBe(true);
  });

  test('says nothing when nobody is behind, and nothing before it is told what to check against', async () => {
    const t = rig({ running: ['f1'] });
    t.feature.signInFinished('a');
    await settle();
    t.feature.keep(t.keep);
    await ask(t.feature, 'f1');
    t.feature.signInFinished('a');
    await settle();
    expect(behindEvents(t.published)).toEqual([]);
  });

  test('a wrapper that moved port names the ferrets whose launch holds the old address', async () => {
    const t = rig({ running: ['f1', 'f2'] });
    t.feature.keep(t.keep);
    await ask(t.feature, 'f1');
    await ask(t.feature, 'f2');
    t.launcher.autoReady = false;
    t.launcher.processes[0]!.crash(1);
    await settle();
    await t.clock.advance(1_000);
    // The restart on the same port finds it taken.
    t.launcher.processes[1]!.emit({ type: 'port-taken' });
    t.launcher.autoReady = true;
    t.launcher.processes[1]!.crash(1);
    await settle();
    expect(behindEvents(t.published)).toEqual([{ server: 'a', reason: 'moved', ferrets: ['f1', 'f2'] }]);
  });

  test('a refresh is not a finished sign-in: no event, but a parked wrapper is given the store’s answer', async () => {
    const t = rig();
    t.feature.keep(t.keep);
    t.feature.signInChanged('a');
    await settle();
    expect(behindEvents(t.published)).toEqual([]);
  });
});
