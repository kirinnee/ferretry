import { expect, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { type AskRef, AsksPortV2, TopicsLive } from '../../../contract/v2/index.ts';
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

/** The halves a host runs: changed between two starts, it is a plugin switched on or off. */
type Plugins = Parameters<typeof testHost>[0]['plugins'][number][];

/** A topic whose owner answered "keep going on its own", and the call that stores it. */
async function ownerSaysOwn(plugins: Parameters<typeof testHost>[0]['plugins']) {
  const host = await testHost({ plugins, fakes: { gate: new FakeGate() }, everyDirectory: true });
  const transport = host.provided(AsksPortV2, 'asks');
  if (!transport.oneOff || !transport.topicFields) throw new Error('topic methods missing');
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
    { requestId: 'gate-answer', by: 'device:phone' },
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

test('switched off, no topic has a permission to read and none is applied: a stored own never lets a merge through; on again it is back', async () => {
  const plugins: Plugins = [asks, topicsOn];
  const made = await ownerSaysOwn(plugins);
  let host = made.host;
  const { topic, answerId } = made;
  try {
    await made.transport.setTopicAutonomy?.(topic, 'own', { answerId }, { requestId: 'gate-apply' });
    plugins.pop();
    host = await host.restart();
    const off = host.provided(AsksPortV2, 'asks');
    expect((await off.readTopic?.(topic))?.topic.autonomy).toBe('own');
    expect(await off.topicFields?.(topic)).toBeUndefined();
    // Absent, not a quiet no-op and not a throw: Board then refuses the owner's press and the question stays open.
    expect(off.setTopicAutonomy).toBeUndefined();
    plugins.push(topicsOn);
    host = await host.restart();
    expect((await host.provided(AsksPortV2, 'asks').topicFields?.(topic))?.autonomy).toBe('own');
  } finally {
    await host.stop();
  }
});

const question = {
  title: 'May the shed go live?',
  premise: 'The shed is ready.',
  context: '',
  whereWeAre: 'Everything is painted.',
  rounds: [{ action: { type: 'got-it' as const }, after: 'It goes live.' }],
  links: { tasks: [], artifacts: [] },
};

test('while it is off a plugin has no standing topic to ask on, and its questions are made on none; on again they are found, not made twice', async () => {
  const plugins: Plugins = [asks];
  let host = await testHost({ plugins, fakes: { gate: new FakeGate() }, everyDirectory: true });
  try {
    const off = host.provided(AsksPortV2, 'asks');
    expect(off.standingTopic).toBeUndefined();
    const raised = (await off.raiseAgenda?.(
      { agenda: question, urgency: 1 },
      { requestId: 'q-1', raiseKey: 'q:1' },
    )) as AskRef;
    expect((await off.readAgenda?.(raised))?.topic).toBe(raised as never);
    const code = { key: 'code:1', title: 'Sign in', premise: 'A code is waiting.', after: 'It signs in.' };
    const once = await off.oneOff?.(code);
    expect(once?.topic).toBe(once?.agenda as never);
    expect((await off.find({ type: ['topic'], state: ['open', 'archived'] })).rows).toEqual([]);

    plugins.push(topicsOn);
    host = await host.restart();
    const on = host.provided(AsksPortV2, 'asks');
    expect(typeof on.standingTopic).toBe('function');
    expect(await on.raiseAgenda?.({ agenda: question, urgency: 1 }, { requestId: 'q-1', raiseKey: 'q:1' })).toBe(
      raised as never,
    );
    expect(await on.oneOff?.(code)).toEqual(once as never);
    expect((await on.find({ type: ['topic'], state: ['open', 'archived'] })).rows).toEqual([]);
    // A plugin's question that names no topic is taken while they are on, too: it is never lost.
    const third = (await on.raiseAgenda?.(
      { agenda: question, urgency: 1 },
      { requestId: 'q-2', raiseKey: 'q:2' },
    )) as AskRef;
    expect((await on.readAgenda?.(third))?.topic).toBe(third as never);
  } finally {
    await host.stop();
  }
});
