/**
 * The input card's adapter when a raise comes while a restart sweep awaits Vault's liveness answer (review round 8): the card and its
 * stays open, and only what an older build made beside it is closed. The same sequence on a real asks.sqlite is in Asks' own tests (`round8.test.ts`): a package's tests reach
 * another package's daemon only through its contract (`context-imports`), so the adapter runs here over the shared Asks stand-in.
 */
import { expect, test } from 'bun:test';
import { StubAsksV2Store, withOneOff } from '@ferretry/core-asks/contract/v2/testing';
import { InputAsksAdapter } from '../../../../daemon/adapters/inputs/asks.ts';
import type { InputCard } from '../../../../daemon/lib/inputs/ports.ts';

const asks = withOneOff(new StubAsksV2Store().view('vault'));

const card = (requestId: string): InputCard => ({
  requestId,
  title: 'Input',
  ask: 'Type the value',
  prompt: 'Value:',
  blocking: true,
  expiresAt: '2026-12-30T12:00:00.000Z',
});
const open = async (key: string): Promise<number> => (await asks.find({ key, state: ['open'], limit: 1 })).rows.length;

test('a card raised again while the restart sweep awaits the liveness answer stays open, alone, and the raise answers the original ask', async () => {
  // Arrange: an older build raised the card and its small agenda; the new process has held nothing yet
  const earlier = new InputAsksAdapter(asks, { promptOf: async () => undefined });
  const first = await earlier.raise('f1', card('sqliteprobe'));
  expect(first.ok).toBe(true);
  await asks.oneOff?.({ key: 'vault.input:sqliteprobe', title: 'The same again', premise: 'p', after: 'a' });
  expect([await open('vault.input:sqliteprobe'), await open('oneoff:vault.input:sqliteprobe')]).toEqual([1, 1]);
  const adapter = new InputAsksAdapter(asks, { promptOf: async () => undefined });
  let release = (): void => undefined;
  const paused = new Promise<void>(resolve => {
    release = resolve;
  });
  let reading = (): void => undefined;
  const started = new Promise<void>(resolve => {
    reading = resolve;
  });

  // Act: the sweep's turn comes and its liveness read is paused; the same card is raised; the read answers "not pending"
  const sweeping = adapter.sweep(async () => {
    reading();
    await paused;
    return false;
  });
  await started;
  const raising = adapter.raise('f1', card('sqliteprobe'));
  release();
  await sweeping;
  const raised = await raising;

  // Assert
  expect(raised).toEqual(first);
  expect([await open('vault.input:sqliteprobe'), await open('oneoff:vault.input:sqliteprobe')]).toEqual([1, 0]);
});
