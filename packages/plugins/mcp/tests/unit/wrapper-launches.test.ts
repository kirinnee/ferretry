import { describe, expect, test } from 'bun:test';
import { runningWrapperLaunches } from '../../daemon/adapters/wrapper-launches.ts';
import { WrapperLaunches, type WrapperLaunch } from '../../daemon/lib/wrapper/launch.ts';
import { credentialDigest } from '../../daemon/lib/wrapper/digest.ts';
import type { McpLaunchSubject } from '../../daemon/lib/launch-parts.ts';

const subject = { ferret: 'f1', harness: 'claude-code', folder: '/w/f1', runtime: 'work' } as McpLaunchSubject;
const at = '2026-12-21T20:00:00Z';

describe('a prepared grant commits only to the launch that really started', () => {
  test('the old launch and an unfinished preparation cannot commit; a newer matching receipt can', () => {
    const launches = new WrapperLaunches();
    const attempt = launches.prepare(subject, 'previous', 10);
    const live: WrapperLaunch = { id: 'f1', subject, launchId: 'new', launchedAt: 11 };
    expect(launches.commit(live)).toBeUndefined();
    launches.prepared('nobody', attempt);
    launches.prepared('f1', 'wrong-attempt');
    launches.prepared('f1', attempt);
    for (const changed of [
      { id: 'another' },
      { launchId: undefined },
      { launchId: 'previous' },
      { launchedAt: undefined },
      { launchedAt: 9 },
      { subject: undefined },
      { subject: { ...subject, runtime: 'another' } },
    ])
      expect(launches.commit({ ...live, ...changed })).toBeUndefined();
    expect(launches.commit(live)).toEqual({ attempt, launchId: 'new', servers: new Set() });
    expect(launches.commit(live)).toBeUndefined();
  });

  test('a new ferret can commit its first launch; a later preparation supersedes an earlier one', () => {
    const launches = new WrapperLaunches();
    const previous = launches.prepare(subject, undefined, 10);
    const current = launches.prepare(subject, undefined, 10);
    launches.prepared('f1', previous);
    const live = { id: 'f1', subject, launchId: 'first', launchedAt: 10 };
    expect(launches.commit(live)).toBeUndefined();
    launches.prepared('f1', current);
    expect(launches.commit(live)).toEqual({ attempt: current, launchId: 'first', servers: new Set() });
  });
});

describe('Ferrets proves the committed launch through its existing ports', () => {
  function ports(
    options: {
      handle?: string;
      handles?: Array<string | undefined>;
      record?: boolean;
      runtime?: boolean;
      moved?: boolean;
      local?: boolean;
      stopped?: boolean;
      fail?: boolean;
      noReader?: boolean;
    } = {},
  ) {
    let reads = 0;
    return {
      list: async () => [
        {
          id: 'f1',
          harness: 'claude-code',
          state: options.stopped ? 'stopped' : 'working',
          ...(options.local === false ? {} : { folder: '/w/f1' }),
          ...(options.runtime === false ? {} : { runtime: 'work' }),
          ...(options.moved ? { movedTo: { daemonId: 'away', ferretId: 'f1', machine: 'elsewhere' } } : {}),
        },
      ],
      handle: async () => {
        if (options.fail) throw new Error('unreadable');
        return options.handles === undefined ? options.handle : options.handles[reads++];
      },
      ...(options.noReader
        ? {}
        : {
            launchRecord: async () => {
              if (options.fail) throw new Error('unreadable');
              return options.record === false ? undefined : { at, entries: [] };
            },
          }),
    } as never;
  }

  test('the identity binds the durable receipt and runner handle; current settings remain separate', async () => {
    expect(await runningWrapperLaunches(ports({ handle: '%1' }))).toEqual([
      {
        id: 'f1',
        subject,
        launchedAt: Date.parse(at),
        launchId: credentialDigest(JSON.stringify(['%1', at])),
      },
    ]);
    const withoutRuntime = await runningWrapperLaunches(ports({ handle: '%1', runtime: false }));
    expect(withoutRuntime[0]?.launchId).toBe((await runningWrapperLaunches(ports({ handle: '%1' })))[0]?.launchId);
  });

  test('absent, changed or unreadable launch evidence never invents an identity', async () => {
    for (const options of [
      {},
      { handle: '%1', record: false },
      { handle: '%1', noReader: true },
      { handles: ['%1', '%2'] },
      { handles: ['%1', undefined] },
      { fail: true },
    ]) {
      expect((await runningWrapperLaunches(ports(options)))[0]?.launchId).toBeUndefined();
    }
    for (const options of [{ local: false }, { moved: true }])
      expect(await runningWrapperLaunches(ports(options))).toEqual([{ id: 'f1' }]);
    expect(await runningWrapperLaunches(ports({ stopped: true }))).toEqual([]);
  });
});
