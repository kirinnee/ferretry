/** What the end of a loop reads of Ferrets, and how it stops one: only if nobody started it again in between (`familyAdapter`). */
import { describe, expect, test } from 'bun:test';
import { STOP_DECLINED, STOP_LAUNCH_MOVED } from '@ferretry/core-ferrets/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { familyAdapter } from '../../daemon/lib/rounds/adapters.ts';

const AT = '2026-12-24T22:00:00.000Z';
const cause = (act: string, actor: object, at = AT) => ({ act, actor, at, bootId: 'boot' });
const over = (port: object) => familyAdapter(port as never);

describe('who started it last', () => {
  const lastOf = async (answer: unknown) => await over({ causes: async () => answer }).lastStart('oak');
  const read = (...causes: object[]) => ({ kind: 'read', causes });

  test('the newest start or revive, never a stop', async () => {
    const later = '2026-12-24T22:05:00.000Z';
    expect(
      await lastOf(
        read(
          cause('start', { kind: 'ferret', id: 'elm' }),
          cause('revive', { kind: 'owner' }, later),
          cause('stop', { kind: 'daemon' }),
        ),
      ),
    ).toEqual({ kind: 'known', at: Date.parse(later), by: 'owner' });
  });
  test('a revive by the daemon, the Warden or a reboot is passed over: the start before it decides', async () => {
    const later = '2026-12-24T22:05:00.000Z';
    for (const kind of ['daemon', 'warden', 'reboot'])
      expect(
        await lastOf(read(cause('revive', { kind: 'ferret', id: 'fy-lead' }), cause('revive', { kind }, later))),
      ).toEqual({ kind: 'known', at: Date.parse(AT), by: { ferret: 'fy-lead' } });
    expect(await lastOf(read(cause('revive', { kind: 'daemon' }), cause('revive', { kind: 'warden' }, later)))).toEqual(
      {
        kind: 'known',
        at: Date.parse(AT),
        by: 'recovered',
      },
    );
  });
  test('a ferret is named; a first start by a plugin is the machine, a revive by one is the plugin', async () => {
    expect(await lastOf(read(cause('revive', { kind: 'ferret', id: 'fy-lead' })))).toMatchObject({
      by: { ferret: 'fy-lead' },
    });
    for (const actor of [{ kind: 'plugin', id: 'pack' }, { kind: 'daemon' }, { kind: 'warden' }])
      expect(await lastOf(read(cause('start', actor)))).toMatchObject({ kind: 'known', by: 'machine' });
    expect(await lastOf(read(cause('revive', { kind: 'plugin', id: 'board' })))).toMatchObject({ by: 'plugin' });
  });
  test('anything that cannot be read whole is unknown, and says why', async () => {
    expect(await lastOf({ kind: 'damaged', causes: [cause('start', { kind: 'owner' })], unreadable: 1 })).toEqual({
      kind: 'unknown',
      why: 'damaged',
    });
    expect(await lastOf({ kind: 'absent' })).toEqual({ kind: 'unknown', why: 'absent' });
    expect(await lastOf(read(cause('stop', { kind: 'daemon' })))).toMatchObject({ kind: 'unknown' });
    expect(await over({}).lastStart('oak')).toEqual({ kind: 'unknown', why: 'unavailable' });
  });
});

test('the living, with who a person started, and who is below whom', async () => {
  const asked: unknown[] = [];
  const port = over({
    list: async (filter: unknown) => {
      asked.push(filter);
      return [
        { id: 'oak', name: 'Oak', folder: '/work/oak', birth: 'agent' },
        { id: 'far', name: 'Far', birth: 'person' },
      ];
    },
    mayTouch: (root: string, ferret: string) => root === 'elm' && ferret === 'oak',
  });
  expect(await port.living()).toEqual([
    { id: 'oak', name: 'Oak', folder: '/work/oak', person: false },
    { id: 'far', name: 'Far', folder: undefined, person: true },
  ]);
  expect(asked).toEqual([{ live: true }]);
  expect(port.below('elm', 'oak')).toBe(true);
  expect(port.below('oak', 'elm')).toBe(false);
});

describe('the stop', () => {
  const still = async () => true;
  test('names the launch it saw and asks once more in the ferret’s own queue', async () => {
    const stops: unknown[][] = [];
    const port = over({ handle: async () => '%7', stop: async (...asked: unknown[]) => void stops.push(asked) });
    expect(await port.stop('oak', 'over', still)).toBe(true);
    expect(stops).toEqual([['oak', 'polite', 'over', { launch: '%7', confirm: still }]]);
  });
  test('one that still waits to start has no launch: its wait is cancelled', async () => {
    const stops: unknown[][] = [];
    const port = over({ handle: async () => undefined, stop: async (...asked: unknown[]) => void stops.push(asked) });
    await port.stop('oak', 'over', still);
    expect(stops).toEqual([['oak', 'polite', 'over', undefined]]);
    expect(await port.stop('oak', 'over', async () => false)).toBe(false);
    expect(stops).toHaveLength(1);
  });
  test('called off because somebody started it again is no failure; anything else is', async () => {
    const failing = (error: Error) =>
      over({
        handle: async () => '%7',
        stop: async () => {
          throw error;
        },
      }).stop('oak', 'over', still);
    expect(await failing(new ApiError(409, 'called off', STOP_DECLINED))).toBe(false);
    expect(await failing(new ApiError(409, 'moved', STOP_LAUNCH_MOVED))).toBe(false);
    expect(failing(new ApiError(409, 'busy', 'conflict'))).rejects.toThrow('busy');
    expect(failing(new Error('away'))).rejects.toThrow('away');
  });
});
