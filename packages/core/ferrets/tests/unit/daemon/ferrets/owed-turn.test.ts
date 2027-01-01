import { describe, expect, test } from 'bun:test';
import {
  owedTurnId,
  PERSON_ORIGIN,
  type RunnerDeliveryFailure,
  type RunnerHandle,
} from '../../../../contract/index.ts';
import { FakeRunnerFailure } from '../../../../contract/testing/index.ts';
import { started, world, type World } from '../../../support/daemon/deliver-turns-world.ts';

/**
 * A RELAUNCH WHOSE HARNESS IS ONLY SLOW: its turn is handed on and typed when the ferret is ready, so the relaunch has worked. Only where
 * NOTHING was typed for sure; everything else is refused as before. Fixture values only.
 */

interface Owed {
  readonly ferret: string;
  readonly key: string;
  readonly text: string;
}

const busy: RunnerDeliveryFailure = { kind: 'not_ready', why: 'busy' };

/** A stopped ferret whose next pane never takes a line, and what the relaunch hands on. */
async function slow(
  failure: RunnerDeliveryFailure | Error = busy,
  taken: ((turn: Owed) => Promise<boolean>) | undefined = async () => true,
) {
  const w = await world();
  const id = await started(w, 'Build the thing.');
  await w.service.stop(id as never, 'now');
  const owed: Owed[] = [];
  if (taken !== undefined)
    w.ports.owe = async (ferret, turn) => {
      owed.push({ ferret, ...turn });
      return await taken({ ferret, ...turn });
    };
  w.runner.deliver = async (_handle: RunnerHandle) => {
    throw failure instanceof Error ? failure : new FakeRunnerFailure(failure);
  };
  return { w, id, owed };
}

const again = async (w: World, id: string, more: object = {}) =>
  await w.service.resume(id as never, 'Again.', { origin: PERSON_ORIGIN, ...more });

describe('a relaunch whose harness is not ready in time', () => {
  for (const [name, failure] of [
    ['still starting', busy],
    ['behind a dialog', { kind: 'not_ready', why: 'dialog' }],
    ['with words in its box', { kind: 'composer_occupied', draft: 'FIXTURE_DRAFT' }],
    ['with a box that cannot be read', { kind: 'composer_unreadable' }],
  ] as const)
    test(`${name}: it has worked, and its turn is handed on once, as the line it would have typed`, async () => {
      const { w, id, owed } = await slow(failure);

      expect((await again(w, id)).ok).toBe(true);

      expect(owed).toHaveLength(1);
      expect(owed[0]?.text).toContain('turn-002');
      // For THIS launch and THIS turn: a stop or another launch in between ends it.
      const launches = w.registry.get(id as never)?.launchCount ?? 0;
      expect(launches).toBe(2);
      expect(owed[0]?.key).toBe(owedTurnId(id as never, launches, 2));
      expect(w.registry.get(id as never)?.state).toBe('working');
    });

  for (const [name, failure] of [
    ['a line that may have landed', { kind: 'unconfirmed', stranded: false }],
    ['a line left in the box', { kind: 'unconfirmed', stranded: true }],
    ['a program that ended', { kind: 'not_ready', why: 'exited' }],
    ['a hold', { kind: 'held', code: 'forbidden' }],
    ['a failure that says nothing about the keys', new Error('FIXTURE terminal broke')],
  ] as const)
    test(`${name} is never handed on: it is refused as before`, async () => {
      const { w, id, owed } = await slow(failure as RunnerDeliveryFailure | Error);

      expect((await again(w, id)).ok).toBe(false);
      expect(owed).toEqual([]);
    });

  test('a pane that is gone is an end, not a slow start', async () => {
    const { w, id, owed } = await slow();
    w.runner.paneOf = async () => 'gone';

    expect((await again(w, id)).ok).toBe(false);
    expect(owed).toEqual([]);
  });

  test('a relaunch a message made is left to that message, whose own row types it again', async () => {
    const { w, id, owed } = await slow();

    expect((await again(w, id, { onCarried: () => undefined })).ok).toBe(false);
    expect(owed).toEqual([]);
  });

  for (const [name, taken] of [
    ['nobody types it later', undefined],
    ['it was not taken', async () => false],
    ['handing it on broke', async () => await Promise.reject(new Error('FIXTURE disk full'))],
  ] as const)
    test(`${name}: the relaunch is refused in the words of before`, async () => {
      const { w, id } = await slow(busy, taken as ((turn: Owed) => Promise<boolean>) | undefined);
      if (taken === undefined) delete w.ports.owe;

      const resumed = await again(w, id);

      expect(resumed.ok).toBe(false);
      if (!resumed.ok) expect(resumed.error.reason).toContain('stop and resume it');
    });
});
