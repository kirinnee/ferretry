import { expect, spyOn, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { AsksPortV2, TopicsLive } from '../../../contract/v2/index.ts';
import asks from '../../../daemon/index.ts';
import { TopicsService } from '../../../daemon/lib/topics/service.ts';

/** The Topics plugin as far as Asks can see it: while it takes `topics.live`, a topic's permission is read and applied. */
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

test('the composed startup, held-delivery and archive jobs retain an ask by reference', async () => {
  const host = await testHost({ plugins: [asks, topicsOn], fakes: { gate: new FakeGate() }, everyDirectory: true });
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
      { effect: 'choose', choice: 'Keep going on its own', version: 1 },
      { requestId: 'composition-answer', by: 'device:phone' },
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

test('the composed daemon raises, pushes, expires and ends a Request through the view and the one wake job', async () => {
  const host = await testHost({ plugins: [asks], fakes: { gate: new FakeGate() }, everyDirectory: true });
  try {
    const warden = host.provided(AsksPortV2, {
      id: 'warden',
      permissions: {},
      ownedSecretReferences: () => new Set<string>(),
    });
    const expiresAt = new Date(host.clock.nowMs() + 10 * 60_000).toISOString();
    const raise = (key: string) =>
      warden.raiseRequest?.(
        {
          title: 'Disk full',
          premise: 'Ferrets are paused.',
          round: { action: { type: 'got-it' }, after: 'Work resumes.' },
          request: { place: 'request', expiresAt, default: 'fail', problemKey: key, cause: 'disk-full' },
        },
        { requestId: `composed-${key}` },
      );
    const ended = await raise('composed-end');
    expect(await warden.requestPush?.(ended?.id as never)).toEqual({ push: true });
    await warden.endRequest?.(ended?.id as never, 'resolved', { requestId: 'composed-end-1' });
    const expiring = await raise('composed-expire');
    // An item that breaks the look beside it holds up no Request.
    const look = spyOn(TopicsService.prototype, 'onePressAll').mockResolvedValue(['A9: it does not read']);
    await host.clock.advance(11 * 60_000);
    await host.runJob('asks-wake');
    expect(look).toHaveBeenCalledTimes(1);
    look.mockRejectedValue(new Error('the disk is full'));
    await host.runJob('asks-wake').catch(() => undefined);
    look.mockRestore();
    expect(await warden.show(expiring?.id as never)).toMatchObject({ state: 'open' });
    expect((await warden.answers({ ask: expiring?.id as never })).rows).toHaveLength(1);
  } finally {
    await host.stop();
  }
});
