import { describe, it } from 'bun:test';
import should from 'should';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import {
  ferretLastWords,
  ferretNewsOnlyRequest,
  ferretRequestCoachPorts,
  sayNowOrTakeBack,
} from '../../daemon/request-coach.ts';

/** The coach's reads over Conversation and Asks: its last words are the newest thing said or done, and only a ferret's own message counts. */

type Events = readonly Record<string, unknown>[];
const conversationOf = (events: Events | 'refused' | 'throws') => ({
  transcriptEvents: async () => {
    if (events === 'throws') throw new Error('no transcript');
    if (events === 'refused') return { ok: false as const, error: { code: 'unreadable' } };
    return { ok: true as const, value: { events } };
  },
});
// The fake carries only the fields the reader looks at; the cast stands where the real type has many more.
const wordsOf = async (events: Events | 'refused' | 'throws') =>
  await ferretLastWords(conversationOf(events) as never, 'ryu' as never);

const said = (role: string, text: string, over: Record<string, unknown> = {}) => ({
  kind: 'message',
  role,
  text,
  ...over,
});

describe('ferretLastWords', () => {
  it('should be the ferret’s own newest message when nothing came after it but bookkeeping', async () => {
    should(
      await wordsOf([
        said('user', 'go'),
        said('assistant', 'Shall I merge it now or wait?'),
        { kind: 'usage' },
        { kind: 'turn' },
      ]),
    ).eql({ text: 'Shall I merge it now or wait?' });
  });

  it('should have no words to coach on when a tool call, a result or an owner message came after the question', async () => {
    should(await wordsOf([said('assistant', 'Shall I?'), { kind: 'tool-call', role: 'assistant' }])).eql({
      text: undefined,
    });
    should(await wordsOf([said('assistant', 'Shall I?'), { kind: 'tool-result', role: 'user' }])).eql({
      text: undefined,
    });
    should(await wordsOf([said('assistant', 'Shall I?'), said('user', 'yes')])).eql({ text: undefined });
  });

  it('should not read the harness’s own text as the ferret speaking', async () => {
    should(await wordsOf([said('assistant', 'Shall I carry on with it?', { inputSource: 'harness' })])).eql({
      text: undefined,
    });
  });

  it('should be unknown, never "no question", when the tail is empty, refused or throws', async () => {
    should(await wordsOf([])).be.undefined();
    should(await wordsOf([{ kind: 'usage' }])).be.undefined();
    should(await wordsOf('refused')).be.undefined();
    should(await wordsOf('throws')).be.undefined();
  });
});

describe('sayNowOrTakeBack', () => {
  const cancels: string[] = [];
  const stand = (cancelled: () => Promise<unknown>) =>
    ({
      cancelQueued: async (ferret: string, message: string) => {
        cancels.push(`${ferret}:${message}`);
        return await cancelled();
      },
    }) as unknown as Pick<ConversationApi, 'cancelQueued'>;
  const yes = stand(async () => ({ ok: true }));

  it('should say sent, and cancel nothing, for a word that was typed or that has no record', async () => {
    should(await sayNowOrTakeBack(async () => ({ delivered: true, sendId: 's1' }), yes, 'ryu', 'hi')).equal('sent');
    should(await sayNowOrTakeBack(async () => ({ delivered: false }), yes, 'ryu', 'hi')).equal('sent');
    should(cancels).eql([]);
  });

  it('should take back a word that waits in the queue', async () => {
    should(await sayNowOrTakeBack(async () => ({ delivered: false, sendId: 's2' }), yes, 'ryu', 'hi')).equal(
      'withdrawn',
    );
    should(cancels).eql(['ryu:s2']);
  });

  it('should say nothing when what became of a word could not be told', async () => {
    let failure: unknown;
    await sayNowOrTakeBack(undefined, yes, 'ryu', 'hi').catch((error: unknown) => {
      failure = error;
    });
    should(failure).be.an.Error();
  });

  it('should count a word that can no longer be taken back as sent', async () => {
    const say = async () => ({ delivered: false, sendId: 's3' });
    should(
      await sayNowOrTakeBack(
        say,
        stand(async () => ({ ok: false })),
        'ryu',
        'hi',
      ),
    ).equal('sent');
    should(
      await sayNowOrTakeBack(
        say,
        stand(async () => Promise.reject(new Error('down'))),
        'ryu',
        'hi',
      ),
    ).equal('sent');
  });
});

describe('ferretRequestCoachPorts', () => {
  it('should read a ferret’s open Requests from Asks, and pass the rest through', async () => {
    const asks = {
      find: async () => ({
        rows: [{ raisedBy: 'agent', from: 'ryu', at: '2026-12-19T20:00:00.000Z' }],
        next: null,
      }),
    } as unknown as AsksApiV2;
    const sent: string[] = [];
    const ports = ferretRequestCoachPorts(
      {
        asks,
        conversation: conversationOf([said('assistant', 'Which one do you want me to use?')]) as never,
        fleet: async () => [],
        allowed: async () => true,
        ownerHold: async () => 'held',
        nudge: async (id, message) => {
          sent.push(`${id}:${message}`);
          return 'sent';
        },
      },
      {
        memory: { read: async () => ({}), write: async () => undefined },
        kindMemory: { read: async () => ({}), write: async () => undefined },
        record: () => undefined,
        nowMs: () => 1,
      },
    );
    should(await ports.newsOnlyRequest('ryu')).be.undefined();
    should(await ports.hasOpenRequest('ryu')).be.true();
    should(await ports.hasOpenRequest('other')).be.false();
    should(await ports.lastWords('ryu')).eql({ text: 'Which one do you want me to use?' });
    should(await ports.ownerHold('ryu')).equal('held');
    await ports.nudge('ryu', 'hi');
    should(sent).eql(['ryu:hi']);
    should(await ports.allowed()).be.true();
    should(await ports.fleet()).eql([]);
    should(ports.nowMs()).equal(1);
  });
});

describe('ferretNewsOnlyRequest', () => {
  const row = (over: Record<string, unknown>) => ({
    id: 'A1',
    type: 'yesno',
    title: 'PR 9 merged',
    state: 'open',
    from: 'ryu',
    raisedBy: 'agent',
    at: '2026-12-19T20:00:00.000Z',
    ...over,
  });
  const asksOf = (rows: readonly Record<string, unknown>[]) =>
    ({ find: async () => ({ rows, next: null }) }) as unknown as AsksApiV2;

  it('should be the id of the ferret’s one own open ask that is only news', async () => {
    should(await ferretNewsOnlyRequest(asksOf([row({})]), 'ryu' as never)).equal('A1');
  });

  it('should be nothing for another ferret’s ask, a real question, or no ask', async () => {
    should(await ferretNewsOnlyRequest(asksOf([row({ from: 'other' })]), 'ryu' as never)).be.undefined();
    should(await ferretNewsOnlyRequest(asksOf([row({ title: 'Merge PR 9?' })]), 'ryu' as never)).be.undefined();
    should(await ferretNewsOnlyRequest(asksOf([]), 'ryu' as never)).be.undefined();
  });

  it('should be nothing when two asks look like news: they are not told apart', async () => {
    should(await ferretNewsOnlyRequest(asksOf([row({}), row({ id: 'A2' })]), 'ryu' as never)).be.undefined();
  });
});
