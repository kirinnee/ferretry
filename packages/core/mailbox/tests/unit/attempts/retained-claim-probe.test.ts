import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { idleFacts } from '../../../daemon/lib/attempts/idle-probe.ts';
import { wordKey } from '../../../daemon/lib/attempts/words.ts';
import { flush, proofOf, rig, WINDOW_MS, type MemoryStore, type Rig } from './support.ts';

for (const restart of [false, true])
  test(`expired words stay available to the real probe until their claim is proven, restart=${restart}`, async () => {
    const raw = 'Read the invented file /invented/private.md.';
    const masked = 'Read the invented file [hidden].';
    let identity = 'invented-old-process';
    const process = { id: 'invented-old-file', orderedTyped: true };
    const held: string[] = [];
    const harness = {
      processIdentity: async () => identity,
      observe: async () => ({
        ok: true as const,
        value: { alive: true, dead: false, promptReady: true, activeWork: false },
      }),
      heldAt: async (text: string) => {
        held.push(text);
        return { ok: true as const, value: undefined };
      },
    };
    let current: Rig;
    const open = (store?: MemoryStore): Rig =>
      (current = rig(
        {
          process,
          processIdentity: harness.processIdentity,
          idleBeforeHand: (key, candidates) => idleFacts(harness, key, candidates, () => current.clock.now()),
        },
        store,
      ));
    current = open();
    try {
      const hand = async (sendId: string) => {
        await current.ledger.send({ sendId, text: raw, matchWords: wordKey(masked), order: ['typed'] });
        current.port.settle(current.port.requests.at(-1)!, { result: 'acked' });
        await flush();
      };
      await hand('old');
      const oldAt = current.clock.nowMs();
      await current.clock.advance(WINDOW_MS + 1);
      await flush();
      expect((await current.ledger.status('old'))?.state).toBe('unconfirmed');
      expect(await current.store.get('old')).toMatchObject({
        text: raw,
        matchWords: wordKey(masked),
        words: wordKey(masked),
      });
      if (restart) {
        const store = current.store;
        const at = current.clock.nowMs();
        current.ledger.dispose();
        current = open(store);
        await current.clock.advance(at - current.clock.nowMs());
        await current.ledger.recover();
      }
      identity = 'invented-new-process';
      process.id = 'invented-new-file';
      await hand('new');
      await current.clock.advance(1);
      current.texts.set('new-record', masked);
      current.sources.set('new-record', {
        processId: process.id,
        processIdentity: identity,
        position: 1,
        at: current.clock.now(),
      });
      current.port.proof(proofOf('new-proof', 'new-record'));
      await flush();
      expect(held).toEqual([raw]);
      expect((await current.ledger.status('new'))?.state).toBe('proven');
      expect((await current.ledger.status('old'))?.state).toBe('unconfirmed');
      current.texts.set('old-record', masked);
      current.sources.set('old-record', {
        processId: 'invented-old-file',
        processIdentity: 'invented-old-process',
        position: 1,
        at: instantFromEpochMs(oldAt + 1),
      });
      current.port.proof(proofOf('old-proof', 'old-record'));
      await flush();
      expect((await current.ledger.status('old'))?.state).toBe('proven');
      const old = (await current.store.get('old'))!;
      expect(old.words).toBeUndefined();
      expect(old.text).toBeUndefined();
      expect(old.matchWords).toBeUndefined();
    } finally {
      current!.ledger.dispose();
    }
  });
