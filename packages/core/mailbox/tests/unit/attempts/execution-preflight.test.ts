import { expect, test } from 'bun:test';
import type { TailDeliveryRequest } from '@ferretry/core-ferrets/contract';
import { ledgerDelivery } from '../../../daemon/lib/attempts/executor.ts';

const request: TailDeliveryRequest = {
  ferretId: 'f1',
  sendId: 'invented-send',
  n: 1,
  channel: 'typed',
  text: 'Invented words.',
};

test('a missing or already-started attempt stays unknown even when the current process would refuse it', async () => {
  let entered = 0;
  let claims = 0;
  const store = {
    canExecute: async () => false,
    claimExecution: async () => {
      claims += 1;
      return false;
    },
  };
  const executor = ledgerDelivery({
    owns: async () => true,
    open: async () => store,
    delivery: () => ({
      deliver: async () => {
        entered += 1;
        return { result: 'refused', reason: 'the process changed' };
      },
    }),
  });
  expect(await executor.deliver(request)).toMatchObject({ result: 'unknown' });
  expect(entered).toBe(0);
  expect(claims).toBe(0);
});
