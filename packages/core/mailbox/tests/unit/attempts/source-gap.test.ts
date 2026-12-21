import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { flush, rig, send } from './support.ts';

const process = { id: '0123456789abcdef', orderedTyped: true };

for (const reason of ['line-too-large', 'source-unreadable', 'source-rotated', 'reset'])
  test(`a ${reason} gap forbids negative ordering closure, including after restart; a later exact record still proves the old send`, async () => {
    let f = rig({ process });
    await send(f, 'invented-old', ['typed'], 'Invented old words.');
    f.port.settle(f.port.requests[0]!, { result: 'acked' });
    await flush();
    const entry = (await f.store.get('invented-old'))!;
    // The typed follower must durably report its gap before any later receipt can close this candidate.
    const marked = { ...entry, attempts: entry.attempts.map(attempt => ({ ...attempt, sourceGap: true as const })) };
    await f.store.put(marked);
    f.ledger.dispose();
    f = rig({ process }, f.store);
    await f.ledger.recover();
    await send(f, 'invented-new', ['typed'], 'Invented distinct words.');
    f.port.settle(f.port.requests[0]!, { result: 'acked' });
    await flush();
    await f.clock.advance(1);
    f.texts.set('invented-new-record', 'Invented distinct words.');
    f.sources.set('invented-new-record', {
      processId: process.id,
      position: 20,
      at: instantFromEpochMs(f.clock.nowMs()),
    });
    f.port.proof({ key: 'invented-new-key', recordId: 'invented-new-record', via: 'transcript' });
    await flush();
    expect((await f.ledger.status('invented-new'))?.state).toBe('proven');
    expect((await f.store.get('invented-old'))?.attempts[0]?.sourceClosedAfter).toBeUndefined();
    await f.ledger.drained(process.id);
    expect((await f.store.get('invented-old'))?.attempts[0]?.sourceDrained).toBeUndefined();
    await f.clock.advance(1);
    f.texts.set('invented-old-record', 'Invented old words.');
    f.sources.set('invented-old-record', {
      processId: process.id,
      position: 30,
      at: instantFromEpochMs(f.clock.nowMs()),
    });
    f.port.proof({ key: 'invented-old-key', recordId: 'invented-old-record', via: 'transcript' });
    await flush();
    expect((await f.ledger.status('invented-old'))?.state).toBe('proven');
    expect(f.port.requests).toHaveLength(1);
    f.ledger.dispose();
  });
