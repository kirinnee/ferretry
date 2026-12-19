import { describe, it } from 'bun:test';
import should from 'should';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { AUTONOMY_OWN, AsksSpecAsks, SPEC_APPROVE } from '../../../daemon/adapters/spec-asks.ts';
import { AsksSpecTopics } from '../../../daemon/adapters/spec-topics.ts';

const TASK = { id: 'F1', title: 'Badge colour' } as never;

describe('AsksSpecAsks', () => {
  const view = () => {
    const raised: { input: Record<string, unknown>; meta: { raiseKey?: string; requestId: string } }[] = [];
    const closed: { id: string; reason: string }[] = [];
    const asks = {
      raise: async (input: Record<string, unknown>, meta: { raiseKey?: string; requestId: string }) =>
        void raised.push({ input, meta }),
      find: async (query: { key?: string }) => ({ rows: query.key === 'board.spec:F1:v1' ? [{ id: 'A5' }] : [] }),
      close: async (id: string, input: { reason: string }) => void closed.push({ id, reason: input.reason }),
    } as unknown as Pick<AsksApiV2, 'raise' | 'find' | 'close'>;
    return { raised, closed, adapter: new AsksSpecAsks(asks) };
  };

  it('should raise the owner’s yes as ONE choice about the task, keyed by task and version', async () => {
    const { raised, adapter } = view();

    await adapter.approval({ task: TASK, version: 1, intent: 'Ship it.', reasons: ['his idea'], ferret: 'lead' });
    await adapter.approval({ task: TASK, version: 1, intent: '', reasons: ['his idea'], ferret: 'lead' });

    should(raised[0]?.meta.raiseKey).equal('board.spec:F1:v1');
    should(raised[0]?.input).containEql({
      kind: 'choice',
      about: { kind: 'task', ref: 'F1' },
      raisedBy: 'daemon',
      from: 'lead',
    });
    should(((raised[0]?.input.options ?? []) as { label: string }[]).map(option => option.label)).eql([
      SPEC_APPROVE,
      'Change',
      'Not now',
    ]);
    should(raised[0]?.input.context).equal('Intent: Ship it.');
    should(raised[1]?.input.context).containEql('The spec of &F1');
  });

  it('should raise the topic’s word once with its two exact labels', async () => {
    const { raised, adapter } = view();

    await adapter.autonomy({ topic: { ferret: 'lead', id: 'A7' }, task: TASK, ferret: 'lead' });

    should(raised[0]?.meta.raiseKey).equal('board.autonomy:A7');
    should(((raised[0]?.input.options ?? []) as { label: string }[]).map(option => option.label)).eql([
      AUTONOMY_OWN,
      'Ask me every time',
    ]);
  });

  it('should close the open ask of an entry and nothing for an entry with none', async () => {
    const { closed, adapter } = view();

    await adapter.withdraw('spec:F1:v1', 'withdrawn');
    await adapter.withdraw('spec:F1:v2', 'superseded');

    should(closed).eql([{ id: 'A5', reason: 'withdrawn' }]);
  });
});

describe('AsksSpecTopics', () => {
  const topics = (found: unknown, fails = false) =>
    new AsksSpecTopics({
      topicFields: async () => {
        if (fails) throw new Error('asks is down');
        return found;
      },
    } as never);

  it('should read the owner’s word and his pins, and read an unreadable or missing topic as none', async () => {
    const pins = [{ id: 'dark', text: 'dark mode' }];

    should(await topics({ autonomy: 'own', pinned: pins, title: 't' }).fieldsOf({ ferret: 'lead', id: 'A7' })).eql({
      autonomy: 'own',
      pinned: pins,
    });
    should(await topics(undefined).fieldsOf({ ferret: 'lead', id: 'A7' })).equal(undefined);
    should(await topics(undefined, true).fieldsOf({ ferret: 'lead', id: 'A7' })).equal(undefined);
    should(await topics(undefined).fieldsOf({ ferret: 'lead', id: 'nope' })).equal(undefined);
    should(await new AsksSpecTopics({} as never).fieldsOf({ ferret: 'lead', id: 'A7' })).equal(undefined);
  });
});
