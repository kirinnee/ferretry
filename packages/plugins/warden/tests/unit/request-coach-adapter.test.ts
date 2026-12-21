import { describe, it } from 'bun:test';
import should from 'should';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import {
  ferretIsIdle,
  ferretLastWords,
  ferretNewsOnlyRequest,
  openAskIds,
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
        rows: [{ id: 'A1', title: 'Which one?', raisedBy: 'agent', from: 'ryu', at: '2026-12-19T20:00:00.000Z' }],
        next: null,
      }),
    } as unknown as AsksApiV2;
    const sent: string[] = [];
    const ports = ferretRequestCoachPorts(
      {
        asks,
        ferrets: { get: async () => ({ state: 'idle' }) } as never,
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
        record: () => undefined,
        nowMs: () => 1,
      },
    );
    should(await ports.newsOnlyRequest('ryu', new Set())).be.undefined();
    should(await ports.ferretIdle('ryu')).be.true();
    should([...(await ports.openAskIds())]).eql(['A1']);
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

interface Page {
  readonly rows: readonly { readonly tab: string; readonly body: string }[];
  readonly next: string | null;
}

describe('ferretNewsOnlyRequest', () => {
  const row = (over: Record<string, unknown>) => ({
    id: 'A1',
    ref: '^A1',
    type: 'yesno',
    title: 'PR 9 merged',
    state: 'open',
    from: 'ryu',
    raisedBy: 'agent',
    at: '2026-12-19T20:00:00.000Z',
    ...over,
  });
  /** The full ask Asks shows for a row: the row's words plus the reason. */
  const full = (over: Record<string, unknown> = {}) => ({ ...row({}), why: 'For the record.', ...over });
  const asksOf = (
    rows: readonly Record<string, unknown>[],
    shown: (id: string) => Record<string, unknown> | undefined | 'throws' = id => full({ id, ref: `^${id}` }),
    tabs: (id: string, cursor: string | undefined) => Page | 'throws' = () => ({ rows: [], next: null }),
    messages: (id: string) => readonly { readonly seq: number; readonly text: string }[] | 'throws' = () => [],
  ) =>
    ({
      find: async () => ({ rows, next: null }),
      child: async (id: string, which: string, query?: { cursor?: string }) => {
        if (which === 'messages') {
          const said = messages(id);
          if (said === 'throws') throw new Error('messages unreadable');
          return { rows: said, next: null };
        }
        should(which).equal('tabs');
        const page = tabs(id, query?.cursor);
        if (page === 'throws') throw new Error('tabs unreadable');
        return page;
      },
      show: async (id: string) => {
        const found = shown(id);
        if (found === 'throws') throw new Error('unreadable');
        return found;
      },
    }) as unknown as AsksApiV2;
  const ryu = 'ryu' as never;

  it('should be the id and ref of the ferret’s one own open ask that is verified to be only news', async () => {
    should(await ferretNewsOnlyRequest(asksOf([row({})]), ryu)).eql({ id: 'A1', ref: '^A1' });
  });

  it('should be nothing for another ferret’s ask, a real question, or no ask', async () => {
    should(await ferretNewsOnlyRequest(asksOf([row({ from: 'other' })]), ryu)).be.undefined();
    should(await ferretNewsOnlyRequest(asksOf([row({ raisedBy: 'daemon' })]), ryu)).be.undefined();
    should(await ferretNewsOnlyRequest(asksOf([row({ title: 'Merge PR 9?' })]), ryu)).be.undefined();
    should(await ferretNewsOnlyRequest(asksOf([]), ryu)).be.undefined();
  });

  it('should judge the FULL ask: a row that reads as news is not news when its reason or recommendation asks for work', async () => {
    for (const over of [
      { why: 'Please review the diff and send me feedback.' },
      { recommendation: 'Approve it.' },
      { howToResolve: 'Reply with your thoughts' },
      { context: 'Is it fine?' },
      { options: [{ label: 'a' }, { label: 'b' }] },
    ])
      should(
        await ferretNewsOnlyRequest(
          asksOf([row({})], id => full({ id, ...over })),
          ryu,
        ),
      ).be.undefined();
  });

  it('should read the TABS of the ask too: an ask with ANY tab, even one with only a title, is not news', async () => {
    const tab = (name: string, text: string): Page => ({ rows: [{ tab: name, body: text }], next: null });
    // No tab at all: news.
    should(
      await ferretNewsOnlyRequest(
        asksOf([row({})], undefined, () => ({ rows: [], next: null })),
        ryu,
      ),
    ).eql({
      id: 'A1',
      ref: '^A1',
    });
    // A tab with a question, an innocent body, a title only, or a question in its title: all are a tab, so all are not news.
    for (const page of [
      tab('Release', 'Which region should receive the rollout?'),
      tab('Release', 'Nothing else changed.'),
      tab('Release', ''),
      tab('Which region?', 'For the record.'),
    ])
      should(
        await ferretNewsOnlyRequest(
          asksOf([row({})], undefined, () => page),
          ryu,
        ),
      ).be.undefined();
    // Tabs that cannot be read are not "no tabs".
    should(
      await ferretNewsOnlyRequest(
        asksOf([row({})], undefined, () => 'throws'),
        ryu,
      ),
    ).be.undefined();
  });

  it('should read the conversation MESSAGES of the ask too: an ask with any message, or messages that cannot be read, is not news', async () => {
    const said = [{ seq: 1, text: 'Which region should receive the rollout?' }];
    should(
      await ferretNewsOnlyRequest(
        asksOf([row({})], undefined, undefined, () => []),
        ryu,
      ),
    ).eql({ id: 'A1', ref: '^A1' });
    for (const messages of [said, [{ seq: 1, text: '' }], 'throws' as const])
      should(
        await ferretNewsOnlyRequest(
          asksOf([row({})], undefined, undefined, () => messages),
          ryu,
        ),
      ).be.undefined();
  });

  it('should be nothing, never news, when the full ask cannot be read, is gone, closed or another ask', async () => {
    should(
      await ferretNewsOnlyRequest(
        asksOf([row({})], () => 'throws'),
        ryu,
      ),
    ).be.undefined();
    should(
      await ferretNewsOnlyRequest(
        asksOf([row({})], () => undefined),
        ryu,
      ),
    ).be.undefined();
    should(
      await ferretNewsOnlyRequest(
        asksOf([row({})], () => full({ state: 'dismissed' })),
        ryu,
      ),
    ).be.undefined();
    should(
      await ferretNewsOnlyRequest(
        asksOf([row({})], () => full({ id: 'A2' })),
        ryu,
      ),
    ).be.undefined();
  });

  it('should skip asks already told and read the full ask only for the rest', async () => {
    const shown: string[] = [];
    const asks = asksOf([row({}), row({ id: 'A2', ref: '^A2' })], id => {
      shown.push(id);
      return full({ id, ref: `^${id}` });
    });
    should(await ferretNewsOnlyRequest(asks, ryu, new Set(['A1']))).eql({ id: 'A2', ref: '^A2' });
    should(shown).eql(['A2']);
    // A real ask is dropped by the cheap row test and never read in full.
    shown.length = 0;
    await ferretNewsOnlyRequest(
      asksOf([row({ title: 'Merge PR 9?' })], id => (shown.push(id), full())),
      ryu,
    );
    should(shown).eql([]);
  });

  it('should be nothing when two asks are news: they are not told apart', async () => {
    should(await ferretNewsOnlyRequest(asksOf([row({}), row({ id: 'A2', ref: '^A2' })]), ryu)).be.undefined();
  });
});

describe('openAskIds', () => {
  it('should be the ids of every question open on the machine', async () => {
    const asks = { find: async () => ({ rows: [{ id: 'A1' }, { id: 'A5' }], next: null }) } as unknown as AsksApiV2;
    should([...(await openAskIds(asks))]).eql(['A1', 'A5']);
  });
});

describe('ferretIsIdle', () => {
  const ferretsOf = (found: Record<string, unknown> | undefined | 'throws') =>
    ({
      get: async () => {
        if (found === 'throws') throw new Error('down');
        return found;
      },
    }) as never;

  it('should be true only for a ferret that is idle with no long work declared', async () => {
    should(await ferretIsIdle(ferretsOf({ state: 'idle' }), 'ryu' as never)).be.true();
    for (const state of ['working', 'starting', 'stopped'])
      should(await ferretIsIdle(ferretsOf({ state }), 'ryu' as never)).be.false();
    should(
      await ferretIsIdle(ferretsOf({ state: 'idle', working: { until: '2026-12-19T20:00:00.000Z' } }), 'ryu' as never),
    ).be.false();
  });

  it('should be false, never "idle", when the ferret is unknown or cannot be read', async () => {
    should(await ferretIsIdle(ferretsOf(undefined), 'ryu' as never)).be.false();
    should(await ferretIsIdle(ferretsOf('throws'), 'ryu' as never)).be.false();
  });
});
