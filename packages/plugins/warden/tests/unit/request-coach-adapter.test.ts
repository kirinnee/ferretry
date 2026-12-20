import { describe, it } from 'bun:test';
import should from 'should';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { ferretLastWords, ferretRequestCoachPorts } from '../../daemon/request-coach.ts';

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
        live: async () => true,
        nudge: async (id, message) => {
          sent.push(`${id}:${message}`);
        },
      },
      { memory: { read: async () => ({}), write: async () => undefined }, record: () => undefined, nowMs: () => 1 },
    );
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
