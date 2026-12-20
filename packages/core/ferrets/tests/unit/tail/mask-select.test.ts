import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { createMaskSupply } from '../../../tail/lib/remote-masker.ts';
import { nextId, tailRig } from './support.ts';

test('a refused initial durable selection releases the mask supply without installing a tail', async () => {
  const supply = createMaskSupply({
    clock: fixedClock(),
    transport: { ask: async (_ferret, texts) => ({ ok: true, value: { masked: texts, partial: texts } }) },
  });
  await supply.probe();
  const previous = supply.forFerret('oak');
  let inject = true;
  const rig = tailRig({ masker: supply });
  const mutate = rig.db.mutate;
  rig.db.mutate = mutation => {
    if (inject && mutation.request.requestId.startsWith('tail-checkpoint-')) {
      inject = false;
      return Promise.resolve({ ok: false, error: { kind: 'failed', message: 'Invented selection refusal.' } });
    }
    return mutate(mutation);
  };
  const conn = await rig.connect();
  const answer = await conn.peer.call(nextId(), 'tails.attach', {
    ferretId: 'oak',
    harness: 'fake',
    file: '/invented/empty.jsonl',
  });
  expect(answer.ok).toBe(false);
  expect(rig.host.retained().tails).toBe(0);
  expect(supply.forFerret('oak')).not.toBe(previous);
  conn.daemon.close('ended');
  conn.process.close('ended');
  await rig.host.stop();
  supply.stop();
});
