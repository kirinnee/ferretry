import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { StatePort } from '@ferretry/kernel/contract';
import { AttemptsFile } from '../../../../../core/mailbox/contract/attempts.state.ts';
import { tailDeliveryWorld } from '../../support/tail-delivery-world.ts';

test('a failed handed append after Main reserves a pointer reopens with that exact pointer and delivers once', async () => {
  const base = new MemoryStateFolder().port([AttemptsFile]);
  let blockHanded = true;
  const attempts: StatePort = {
    ...base,
    append: async (file, value, name) => {
      const entry = value as { attempts?: readonly { phase?: string }[] };
      if (blockHanded && entry.attempts?.at(-1)?.phase === 'handed')
        throw new Error('invented crash before handed append');
      return await base.append(file, value, name);
    },
  };
  const w = tailDeliveryWorld({ remote: false, attemptState: attempts });
  const sendId = 'invented-reserved-pointer';
  try {
    await w.submit(sendId, 'Invented long original words.\n'.repeat(3000), { typed: true });
    const before = (await w.rows())[0]!;
    expect(before.path).toBe('turn-file');
    expect(before.matchText).toBeString();
    expect(before.turn).toBeDefined();
    expect(w.requests).toHaveLength(0);
    expect(w.physical.get(sendId) ?? 0).toBe(0);
    await w.restart();
    expect(w.requests).toHaveLength(0);
    expect((await w.rows())[0]).toMatchObject({ matchText: before.matchText, turn: before.turn });
    blockHanded = false;
    w.host(true);
    await w.clock.advance(1000);
    await w.drain();
    await w.drain();
    expect(w.requests).toHaveLength(1);
    expect(w.requests[0]?.text).toBe(before.matchText);
    expect(w.physical.get(sendId)).toBe(1);
    expect((await w.rows())[0]).toMatchObject({ matchText: before.matchText, turn: before.turn });
  } finally {
    await w.stop();
  }
});
