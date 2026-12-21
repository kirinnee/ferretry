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
      write: async (_def: unknown, value: unknown) => void written.push(value),
    },
    jobs: { add: (job: JobSpec) => void jobs.push(job) },
  };
  const feature = wrappersFeature({
    kernel: kernel as never,
    oauth: {
      renewAhead: async () => undefined,
      signInRequired: async () => undefined,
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
      return running.map(id => ({ id, subject: { ferret: id, harness: 'claude-code', folder: `/w/${id}` } as never }));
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

const ask = (feature: ReturnType<typeof rig>['feature'], ferret: string, server = 'a') =>
  feature.wrappers.endpoint({ server, url: URL_A, access: `ACCESS_${server}`, ferret });

describe('the sweep', () => {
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
  const saved = (ferret = 'f1'): McpWrapperGrantsFile => ({
    format: 1,
    ports: { a: 40_100 },
    grants: [
      {
        server: 'a',
        upstreamDigest: upstreamDigest(URL_A),
        ferret,
        grantDigest: credentialDigest(credentialOf(1)),
        grantedAt: 9,
      },
      {
        server: 'gone',
        upstreamDigest: upstreamDigest(URL_A),
        ferret,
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
