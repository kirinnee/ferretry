import { expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { StateBootRecovery } from '../../daemon/adapters/boot-recovery.ts';
import { WARDEN_BOOT_RECOVERY } from '../../contract/boot-recovery.ts';
import { wardenState } from '../support/kernel.ts';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';

const at = '2026-12-20T01:00:00.000Z';
const input = { ask: 'runtime' as const, ferret: ferretId('lost'), harness: 'claude-code' as const, runtime: 'work' };

test('only a durable runtime handoff refuses core; the obligation survives a new service and closes durably', async () => {
  const state = wardenState();
  const ledger = new StateBootRecovery(state);
  expect(await ledger.owed()).toEqual([]);
  expect(await ledger.take({ ask: 'switch' }, true, at, 'boot')).toEqual({ allow: true });
  for (const boot of [undefined, 'unknown']) expect(await ledger.take(input, true, at, boot)).toEqual({ allow: true });
  expect(await ledger.take(input, false, at, 'boot')).toEqual({ allow: true });
  expect((await ledger.take(input, true, at, 'boot')).allow).toBe(false);
  expect((await ledger.take(input, true, at, 'boot')).allow).toBe(false);
  const restarted = new StateBootRecovery(state);
  expect(await restarted.owed()).toEqual([{ ferret: 'lost', askedAt: at, bootId: 'boot' }]);
  await restarted.close('lost');
  expect(await ledger.owed()).toEqual([]);
  await restarted.close('absent');
  const empty = new StateBootRecovery(wardenState());
  await empty.close('absent');
});

test('a failed or damaged write leaves ownership with core; damaged ledgers cannot grant a launch', async () => {
  const state = wardenState();
  state.folder.plant(WARDEN_BOOT_RECOVERY, '{broken');
  const damaged = new StateBootRecovery(state);
  expect((await damaged.take(input, true, at, 'boot')).allow).toBe(true);
  await expect(damaged.owed()).rejects.toThrow('could not be read');
  await expect(damaged.close('lost')).rejects.toThrow('could not be closed');
  const throws = new StateBootRecovery({
    ...state,
    update: async () => {
      throw new Error('disk unavailable');
    },
  } as StatePort);
  expect((await throws.take(input, true, at, 'boot')).allow).toBe(true);
});
