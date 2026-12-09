import { describe, test } from 'bun:test';
import should from 'should';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { rejection } from '../../support/rejection.ts';
import {
  QUOTA_FLOOR_PERCENT,
  QUOTA_RECHECK_MS,
  type RealPortsDeps,
  realPorts,
} from '../../../daemon/runner/adapters.ts';

const NOW = Date.parse('2026-12-09T17:00:00Z');
const PROJECT = '7b1f6a52-0d4b-4c8e-9a3e-5f2f1d8c9e10';

const deps = (overrides: Partial<RealPortsDeps> = {}): RealPortsDeps => ({
  ferrets: {
    reserve: async () => ({ ok: true, value: ferretId('fy-a') }),
    start: async () => ({ ok: true, value: ferretId('fy-a') }),
    stop: async () => undefined,
    get: async ferret =>
      ferret === ferretId('fy-live')
        ? ({ state: 'working' } as never)
        : ferret === ferretId('fy-gone')
          ? undefined
          : ({ state: 'stopped' } as never),
  },
  runtimes: { get: async id => (id === 'claude-sonnet' ? ({ login: 'work' } as never) : undefined) },
  usage: () => ({
    sessionCostUsd: async () => 1.25,
    headroomPercent: async () => 50,
    quota: async () => undefined,
  }),
  projects: () => ({ find: async () => ({ path: '/work/ferretry' }) as never }),
  clock: { nowMs: () => NOW, after: () => () => undefined },
  log: { warn: () => undefined, error: () => undefined, info: () => undefined },
  zone: () => 'UTC',
  sources: [],
  bin: 'fy',
  ...overrides,
});

describe('real ports', () => {
  test('a ferret has ended when it is stopped or gone, not while it works', async () => {
    const ports = realPorts(deps());
    should(await ports.ferretEnded(ferretId('fy-live'))).equal(false);
    should(await ports.ferretEnded(ferretId('fy-dead'))).equal(true);
    should(await ports.ferretEnded(ferretId('fy-gone'))).equal(true);
  });

  test('a price comes from Usage; with Usage absent it throws, so the runner counts it unknown', async () => {
    should(await realPorts(deps()).costUsd(ferretId('fy-a'))).equal(1.25);
    should(String(await rejection(realPorts(deps({ usage: () => undefined })).costUsd(ferretId('fy-a'))))).containEql(
      'Usage is not running',
    );
  });

  test('a login under the floor parks the runtime until its 5-hour window resets, or for five minutes when no reset is known', async () => {
    const low = (reading: unknown) =>
      realPorts(
        deps({
          usage: () => ({
            sessionCostUsd: async () => 0,
            headroomPercent: async () => QUOTA_FLOOR_PERCENT - 1,
            quota: async () => reading as never,
          }),
        }),
      );
    const reset = new Date(NOW + 90 * 60_000).toISOString();
    should(
      await low({
        windows: [
          { label: '5h', resetsAt: reset },
          { label: 'week', resetsAt: new Date(NOW + 9e8).toISOString() },
        ],
      }).parkedUntil('claude-sonnet'),
    ).equal(NOW + 90 * 60_000);
    should(
      await low({
        windows: [{ label: '5h' }, { label: '5h', resetsAt: new Date(NOW - 1000).toISOString() }],
      }).parkedUntil('claude-sonnet'),
    ).equal(NOW + QUOTA_RECHECK_MS);
    should(await low(undefined).parkedUntil('claude-sonnet')).equal(NOW + QUOTA_RECHECK_MS);
  });

  test('a login with room, an unknown headroom, an unknown runtime or no Usage is never parked', async () => {
    should(await realPorts(deps()).parkedUntil('claude-sonnet')).equal(null);
    const unknown = realPorts(
      deps({
        usage: () => ({
          sessionCostUsd: async () => 0,
          headroomPercent: async () => undefined,
          quota: async () => undefined,
        }),
      }),
    );
    should(await unknown.parkedUntil('claude-sonnet')).equal(null);
    should(await realPorts(deps()).parkedUntil('nobody')).equal(null);
    should(await realPorts(deps()).parkedUntil('not a runtime name!')).equal(null);
    should(await realPorts(deps({ usage: () => undefined })).parkedUntil('claude-sonnet')).equal(null);
  });

  test('a project folder is the registered path; unfiled and an absent Projects have none', async () => {
    should(await realPorts(deps()).folderOf(PROJECT)).equal('/work/ferretry');
    should(await realPorts(deps()).folderOf('unfiled')).equal(undefined);
    should(await realPorts(deps({ projects: () => undefined })).folderOf(PROJECT)).equal(undefined);
  });

  test('zone, sources, clock, log and bin pass through', () => {
    const ports = realPorts(deps());
    should(ports.zone()).equal('UTC');
    should(ports.bin).equal('fy');
    should(ports.sources).eql([]);
  });
});
