import { expect, test } from 'bun:test';
import { moveAttempt, newEntry, startAttempt } from '../../../daemon/lib/attempts/rules.ts';
import { wordKey } from '../../../daemon/lib/attempts/words.ts';
import { flush, proofOf, rig } from './support.ts';

for (const phase of ['handed', 'acked', 'unknown'] as const)
  test(`overflow retains the durable guard when the only waiting attempt is ${phase}`, async () => {
    const r = rig();
    try {
      const text = 'Invented waiting words.';
      const started = startAttempt({ ...newEntry('waiting', text, ['typed']), words: wordKey(text) }, r.clock.now());
      if (!started.ok) throw new Error(started.error);
      const handed = moveAttempt(started.value, 1, 'handed', r.clock.now(), { handedOrder: 1 });
      if (!handed.ok) throw new Error(handed.error);
      const saved =
        phase === 'handed'
          ? handed
          : moveAttempt(handed.value, 1, phase, r.clock.now(), phase === 'acked' ? { ackedOrder: 2 } : {});
      if (!saved.ok) throw new Error(saved.error);
      await r.store.put(saved.value);
      for (let n = 0; n < 1_000; n += 1) {
        r.texts.set(`foreign-${n}`, `Invented unrelated words ${n}.`);
        r.port.proof(proofOf(`foreign-key-${n}`, `foreign-${n}`));
      }
      await flush();
      expect(r.store.proofGapUntil).not.toBeNull();
      expect((await r.ledger.status('waiting'))?.state).toBe(phase === 'acked' ? 'awaiting-proof' : 'unconfirmed');
      expect(r.port.requests).toHaveLength(0);
      expect(r.store.proofs).toHaveLength(0);
    } finally {
      r.ledger.dispose();
    }
  });
