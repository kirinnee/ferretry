import { expect, test } from 'bun:test';
import { MemoryStateFolder, fixedClock } from '@ferretry/kernel/testing';
import type { AttemptSettled, SendProof, SendPort } from '@ferretry/core-ferrets/contract';
import { KeyedSerialExecutor } from '../../../contract/index.ts';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import { AttemptStateStore, type AttemptState } from '../../../daemon/adapters/attempt-store.ts';
import { AttemptLedger } from '../../../daemon/lib/attempts/ledger.ts';

const flush = async () => {
  for (let index = 0; index < 8; index += 1) await new Promise<void>(resolve => setImmediate(resolve));
};
async function world() {
  const base = new MemoryStateFolder().port([AttemptsFile]);
  const clock = fixedClock();
  let fail = false;
  let wakes = 0;
  const state: AttemptState = {
    append: base.append.bind(base),
    lines: base.lines.bind(base),
    write: async (...args) => {
      if (fail) {
        fail = false;
        throw new Error('invented compaction failure');
      }
      await base.write(...args);
    },
  };
  const store = await AttemptStateStore.open(state, 'invented-ferret', {
    slackLines: 0,
    trackProjection: true,
    changed: () => {
      wakes += 1;
    },
  });
  const settled = new Set<(value: AttemptSettled) => void>();
  const proofs = new Set<(value: SendProof) => void>();
  const port: SendPort = {
    deliver: async () => {},
    onSettled: listener => {
      settled.add(listener);
      return () => {
        settled.delete(listener);
      };
    },
    onProof: listener => {
      proofs.add(listener);
      return () => {
        proofs.delete(listener);
      };
    },
  };
  const make = (disk: AttemptStateStore) =>
    new AttemptLedger({
      store: disk,
      port,
      clock,
      proofWindowMs: 60_000,
      serial: new KeyedSerialExecutor(),
      texts: { textOf: () => undefined },
      evidence: { look: async () => ({ kind: 'unknown' }) },
    });
  const ledger = make(store);
  const ack = (sendId: string, key: string) => {
    for (const listener of settled) listener({ sendId, n: 1, result: { result: 'acked', key } });
  };
  const proof = (key: string) => {
    for (const listener of proofs) listener({ key, recordId: 'invented-canonical', via: 'transcript' });
  };
  await ledger.send({ sendId: 'invented-first', text: 'Invented words.', order: ['app-server'] });
  ack('invented-first', 'invented-first-key');
  await flush();
  fail = true;
  proof('invented-first-key');
  await flush();
  return {
    store,
    ledger,
    clock,
    ack,
    proof,
    wakes: () => wakes,
    restart: async () => {
      ledger.dispose();
      const reopened = await AttemptStateStore.open(state, 'invented-ferret', { slackLines: 0, trackProjection: true });
      return { store: reopened, ledger: make(reopened) };
    },
  };
}

test('a committed proof still wakes its public fate when the following compaction fails', async () => {
  const w = await world();
  try {
    expect((await w.store.get('invented-first'))?.attempts.at(-1)?.phase).toBe('proven');
    expect(await w.store.pendingProjections()).toHaveLength(1);
    expect(w.wakes()).toBeGreaterThan(0);
  } finally {
    w.ledger.dispose();
  }
});

test('a failed compaction after proof commit cannot let a second key consume the same canonical record', async () => {
  const w = await world();
  try {
    await w.ledger.send({ sendId: 'invented-second', text: 'Invented other words.', order: ['app-server'] });
    w.ack('invented-second', 'invented-second-key');
    w.proof('invented-second-key');
    await w.clock.advance(1000);
    await flush();
    expect((await w.store.get('invented-first'))?.attempts.at(-1)?.phase).toBe('proven');
    expect((await w.store.get('invented-second'))?.attempts.at(-1)?.phase).not.toBe('proven');
  } finally {
    w.ledger.dispose();
  }
});

test('the consumed canonical record also remains unavailable to a second send after a restart', async () => {
  const w = await world();
  const next = await w.restart();
  try {
    await next.ledger.send({ sendId: 'invented-second', text: 'Invented other words.', order: ['app-server'] });
    w.ack('invented-second', 'invented-second-key');
    w.proof('invented-second-key');
    await flush();
    expect((await next.store.get('invented-first'))?.attempts.at(-1)?.phase).toBe('proven');
    expect((await next.store.get('invented-second'))?.attempts.at(-1)?.phase).not.toBe('proven');
  } finally {
    next.ledger.dispose();
  }
});
