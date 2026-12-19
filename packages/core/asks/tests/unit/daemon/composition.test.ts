import { expect, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import { AsksPortV2 } from '../../../contract/v2/index.ts';
import asks from '../../../daemon/index.ts';

test('the composed startup, held-delivery and archive jobs retain an ask by reference', async () => {
  const host = await testHost({ plugins: [asks], fakes: { gate: new FakeGate() }, everyDirectory: true });
  try {
    await host.runJob('topics-reconcile');
    await host.runJob('topics-reconcile-tick');
    // No delivery provider is present: a drain must leave the store usable.
    await host.runJob('asks-drain');
    const api = host.provided(AsksPortV2);
    const id = await api.raise(
      { kind: 'notice', title: 'Retained notice', why: 'The request ended.', raisedBy: 'daemon' },
      { requestId: 'composed-retention' },
    );
    await api.close(id, { reason: 'withdrawn' }, { requestId: 'composed-close' });
    const due = await host.retention.due('ask', 'archive', host.clock.now(), 100);
    expect(due.map(item => item.id)).toContain(id);
    expect(await host.retention.archive('ask', id)).toEqual({ done: true });
    expect(await api.show(id)).toMatchObject({ id, state: 'archived', title: 'Retained notice' });
  } finally {
    await host.stop();
  }
});
