import { describe, it } from 'bun:test';
import should from 'should';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { ferretLastWords, ferretRequestCoachPorts, sayNowOrTakeBack } from '../../daemon/request-coach.ts';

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
  const stand = (
    cancelled: () => Promise<unknown>,
    cancelledSend: () => Promise<unknown> = async () => ({ ok: false }),
  ) =>
    ({
      cancelQueued: async (ferret: string, message: string) => {
        cancels.push(`${ferret}:${message}`);
        return await cancelled();
      },
      cancelSend: async (ferret: string, sendId: string) => {
        cancels.push(`send:${ferret}:${sendId}`);
        return await cancelledSend();
      },
    }) as unknown as Pick<ConversationApi, 'cancelQueued' | 'cancelSend'>;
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

describe('ferretRequestCoachPorts and an item on a topic', () => {
  const ports = (find: (query: { type?: readonly string[] }) => unknown, standing: readonly string[] = []) =>
    ferretRequestCoachPorts(
      {
        asks: {
          find: async (query: { type?: readonly string[] }) => find(query),
          standingItems: async (ferret: string) => (ferret === 'ryu' ? standing : []),
        } as unknown as AsksApiV2,
        conversation: conversationOf([]) as never,
        fleet: async () => [],
        allowed: async () => true,
        ownerHold: async () => 'held',
        nudge: async () => 'sent',
      },
      { memory: { read: async () => ({}), write: async () => undefined }, record: () => undefined, nowMs: () => 1 },
    );

  it('counts a question that is asked with another ferret’s open one, so it is not told to raise it again', async () => {
    const asked = ports(() => ({ rows: [], next: null }), ['A9']);
    should(await asked.hasOpenRequest('ryu')).be.true();
    should(await asked.hasOpenRequest('other')).be.false();
  });

  it('counts a ferret’s open item of type agenda as its ask, so it is not told to raise a second one', async () => {
    // The row is only returned to a query that asks for the type `agenda`.
    const asked = ports(query => ({
      rows:
        query.type?.includes('agenda') === true
          ? [{ type: 'agenda', raisedBy: 'agent', from: 'ryu', at: '2026-12-19T20:00:00.000Z' }]
          : [],
      next: null,
    }));
    should(await asked.hasOpenRequest('ryu')).be.true();
    should(await asked.hasOpenRequest('other')).be.false();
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
        agendaOn: () => false,
        nudge: async (id, message) => {
          sent.push(`${id}:${message}`);
          return 'sent';
        },
      },
      { memory: { read: async () => ({}), write: async () => undefined }, record: () => undefined, nowMs: () => 1 },
    );
    should(await ports.hasOpenRequest('ryu')).be.true();
    should(await ports.hasOpenRequest('other')).be.false();
    should(await ports.lastWords('ryu')).eql({ text: 'Which one do you want me to use?' });
    should(await ports.ownerHold('ryu')).equal('held');
    should(ports.agendaOn?.()).be.false();
    await ports.nudge('ryu', 'hi');
    should(sent).eql(['ryu:hi']);
    should(await ports.allowed()).be.true();
    should(await ports.fleet()).eql([]);
    should(ports.nowMs()).equal(1);
  });
});

describe('sayNowOrTakeBack, for a message Mailbox kept in the send ledger (a ferret the owner drives, a person typing)', () => {
  const cancels: string[] = [];
  const stand = (queue: boolean, ledger: boolean) =>
    ({
      cancelQueued: async (ferret: string, id: string) => {
        cancels.push(`queue:${ferret}:${id}`);
        return { ok: queue };
      },
      cancelSend: async (ferret: string, id: string) => {
        cancels.push(`send:${ferret}:${id}`);
        return { ok: ledger };
      },
    }) as unknown as Pick<ConversationApi, 'cancelQueued' | 'cancelSend'>;

  it('should take back through the send ledger when the queue does not know it and Mailbox named a wait reason', async () => {
    cancels.length = 0;
    const receipt = { delivered: false, sendId: 's3', waitReason: 'typing' };
    should(await sayNowOrTakeBack(async () => receipt, stand(false, true), 'ryu', 'hi')).equal('withdrawn');
    should(cancels).eql(['queue:ryu:s3', 'send:ryu:s3']);
  });

  it('should NOT cancel a message that was typed but is not proven yet: no wait reason, no cancelSend', async () => {
    cancels.length = 0;
    should(
      await sayNowOrTakeBack(async () => ({ delivered: false, sendId: 's4' }), stand(false, true), 'ryu', 'hi'),
    ).equal('sent');
    should(cancels).eql(['queue:ryu:s4']);
  });

  it('should count it sent when neither store cancels it (it was typed meanwhile): never a second one', async () => {
    const receipt = { delivered: false, sendId: 's5', waitReason: 'typing' };
    should(await sayNowOrTakeBack(async () => receipt, stand(false, false), 'ryu', 'hi')).equal('sent');
  });
});
