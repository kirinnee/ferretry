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
    const transport = host.provided(AsksPortV2, 'asks');
    if (!transport.oneOff || !transport.touchTopic || !transport.topicFields || !transport.setTopicAutonomy)
      throw new Error('the composed topic methods are missing');
    const made = await transport.oneOff({
      key: 'composition:topic',
      title: 'Topic',
      premise: 'Work',
      after: 'Continue',
    });
    await transport.touchTopic(made.topic);
    expect(await transport.topicFields(made.topic)).toMatchObject({ title: 'Topic', pinned: [] });
    const approval = await transport.raise(
      {
        kind: 'choice',
        title: 'Autonomy',
        why: 'Choose',
        raisedBy: 'daemon',
        options: [{ label: 'Keep going on its own' }, { label: 'Ask me every time' }],
      },
      { requestId: 'composition-autonomy', raiseKey: `board.autonomy:${made.topic}` },
    );
    await transport.answer(
      approval,
      { effect: 'choose', choice: 'Keep going on its own' },
      { requestId: 'composition-answer', by: 'host' },
    );
    const answer = (await transport.answers({ ask: approval })).rows[0];
    if (answer === undefined) throw new Error('no composed owner answer');
    await transport.setTopicAutonomy(
      made.topic,
      'own',
      { answerId: answer.answerId },
      { requestId: 'composition-apply' },
    );
    expect((await transport.topicFields(made.topic))?.autonomy).toBe('own');
  } finally {
    await host.stop();
  }
});
