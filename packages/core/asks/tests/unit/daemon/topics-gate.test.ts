import { expect, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { AsksPortV2, TopicsLive } from '../../../contract/v2/index.ts';
import asks from '../../../daemon/index.ts';

/** The Topics plugin as far as Asks can see it: it takes `topics.live` while it runs. */
const topicsOn = implementDaemon(
  definePlugin({
    id: 'topics',
    title: 'Topics',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: TopicsLive, key: 'topics' }] },
  }),
  { build: () => ({ hooks: { 'topics.live:topics': { live: true as const } } }) },
);

/** A topic whose owner answered "keep going on its own", and the call that stores it. */
async function ownerSaysOwn(plugins: Parameters<typeof testHost>[0]['plugins']) {
  const host = await testHost({ plugins, fakes: { gate: new FakeGate() }, everyDirectory: true });
  const transport = host.provided(AsksPortV2, 'asks');
  if (!transport.oneOff || !transport.topicFields || !transport.setTopicAutonomy)
    throw new Error('topic methods missing');
  const made = await transport.oneOff({ key: 'gate:topic', title: 'Topic', premise: 'Work', after: 'Continue' });
  const approval = await transport.raise(
    {
      kind: 'choice',
      title: 'Autonomy',
      why: 'Choose',
      raisedBy: 'daemon',
      options: [{ label: 'Keep going on its own' }, { label: 'Ask me every time' }],
    },
    { requestId: 'gate-autonomy', raiseKey: `board.autonomy:${made.topic}` },
  );
  await transport.answer(
    approval,
    { effect: 'choose', choice: 'Keep going on its own' },
    { requestId: 'gate-answer', by: 'host' },
  );
  const answer = (await transport.answers({ ask: approval })).rows[0];
  if (answer === undefined) throw new Error('no owner answer');
  return { host, transport, topic: made.topic, answerId: answer.answerId };
}

test('with the Topics plugin on, the owner\u2019s own is stored and read', async () => {
  const { host, transport, topic, answerId } = await ownerSaysOwn([asks, topicsOn]);
  try {
    await transport.setTopicAutonomy?.(topic, 'own', { answerId }, { requestId: 'gate-apply' });
    expect((await transport.topicFields?.(topic))?.autonomy).toBe('own');
  } finally {
    await host.stop();
  }
});

test('with it off, no topic has a permission to read and none is applied: an own never lets a merge through', async () => {
  const { host, transport, topic, answerId } = await ownerSaysOwn([asks]);
  try {
    expect(await transport.topicFields?.(topic)).toBeUndefined();
    // Absent, not a quiet no-op and not a throw: Board then refuses the owner's press and the question stays open.
    expect(transport.setTopicAutonomy).toBeUndefined();
    expect(answerId).toBeDefined();
    expect(await transport.topicFields?.(topic)).toBeUndefined();
  } finally {
    await host.stop();
  }
});
