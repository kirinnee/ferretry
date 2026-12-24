import { describe, expect, test } from 'bun:test';
import {
  type AskId,
  type AskRow,
  type CloseInput,
  OWNER_QUESTION_KINDS,
  type RaiseInput,
} from '@ferretry/core-asks/contract/v2';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import type { Instant } from '@ferretry/std';
import type { Question } from '../../../contract/index.ts';
import {
  QuestionAsks,
  type QuestionAsksPort,
  entryOfKey,
  questionEntry,
} from '../../../daemon/questions/adapters/question-asks.ts';

const question = (toolUseId: string, over: Partial<Question> = {}): Question => ({
  format: 1,
  toolUseId,
  text: 'Which mode?',
  options: [{ label: 'Fast' }, { label: 'Slow' }],
  multiple: false,
  askedAt: '2026-11-14T01:00:00.000Z' as Instant,
  ...over,
});

const page = (rows: unknown[], next: string | null = null) =>
  ({ v: 1, entity: 'ask', rows, next, version: 1, indexedAt: '2026-12-09T00:00:00.000Z' }) as never;
const cardOf = (id: string, about: 'ferret' | 'task' = 'ferret') =>
  ({ id, about: { kind: about, ref: 'lead' }, state: 'open' }) as unknown as AskRow;

/** An Asks holding open cards by raise key: what a reconcile reads, closes and raises against. */
function board(
  cards: Record<string, string | undefined>,
  over: Partial<QuestionAsksPort> = {},
  nameOf?: (ferret: string) => Promise<string | undefined>,
) {
  const raised: RaiseInput[] = [];
  const keys: (string | undefined)[] = [];
  const closed: { id: string; input: CloseInput }[] = [];
  const reads: (string | undefined)[] = [];
  const port: QuestionAsksPort = {
    raise: async (input, meta) => {
      raised.push(input);
      keys.push(meta?.raiseKey);
      return 'A9' as AskId;
    },
    find: async query => {
      if (query.key !== undefined) {
        const hit = Object.entries(cards).find(([, key]) => key === query.key);
        return page(hit === undefined ? [] : [cardOf(hit[0])]);
      }
      reads.push(query.cursor);
      return query.cursor === undefined
        ? page([cardOf('A1'), cardOf('A2'), cardOf('A3', 'task')], 'p2')
        : page([cardOf('A4')]);
    },
    show: async id => ({ raiseKey: cards[String(id)] }) as never,
    close: async (id, input) => {
      closed.push({ id: String(id), input });
    },
    ...over,
  };
  return { raised, keys, closed, reads, port, asks: new QuestionAsks(port, undefined, nameOf) };
}

describe('the keys a question card carries', () => {
  test('a card names its question by its raise key, and any other key names none', () => {
    expect(entryOfKey('conversation.question:lead:call_1')).toBe('lead:call_1' as never);
    expect(entryOfKey(`conversation.question:${questionEntry('lead', 'a b')}`)).toMatch(/^q:/u);
    expect(entryOfKey('board.gate:F1:plan:1')).toBeUndefined();
    expect(entryOfKey('conversation.question:not valid!')).toBeUndefined();
    expect(entryOfKey(undefined)).toBeUndefined();
  });
});

describe('the card a question is', () => {
  test('is one form field per question it asks, a text field when there is nothing to pick, with its header as the name', async () => {
    const { asks, raised } = board({});
    await asks.raise(
      'lead',
      question('call_1', {
        header: 'Mode',
        more: [question('x', { text: '  ', options: [], header: ' ' }), question('y', { multiple: true })] as never,
      }),
    );
    expect(raised[0]?.kind).toBe('form');
    expect((raised[0] as { fields?: unknown }).fields).toEqual([
      {
        id: '1',
        type: 'one',
        label: 'Which mode?',
        name: 'Mode',
        options: [{ label: 'Fast' }, { label: 'Slow' }],
      },
      { id: '2', type: 'text', label: 'Your answer' },
      { id: '3', type: 'many', label: 'Which mode?', options: [{ label: 'Fast' }, { label: 'Slow' }] },
    ]);
  });

  test('is an open question to reply to when the board cannot hold it as a form, and has the words as its subject and context', async () => {
    const { asks, raised } = board({});
    const tooMany = Array.from({ length: 300 }, (_, n) => ({ label: `option ${String(n)}` }));
    await asks.raise('lead', question('call_1', { text: `${'long '.repeat(100)}end`, options: tooMany }));
    expect(raised[0]?.kind).toBe('reply');
    // The title is the topic: the question, cut at a word. The first line says who asks; the whole question is the context.
    expect(raised[0]?.title.length).toBeLessThanOrEqual(50);
    expect(raised[0]?.title.endsWith('long…')).toBe(true);
    const [first = '', second] = (raised[0] as { why: string }).why.split('\n');
    expect(first.length).toBeLessThanOrEqual(160);
    expect(first.startsWith('A ferret asks: long long')).toBe(true);
    expect(first.endsWith('long…')).toBe(true);
    // The first line is cut, so the whole question follows it in why (the page draws why); the details repeat nothing.
    expect(second).toBe('');
    expect((raised[0] as { why: string }).why.endsWith('long end')).toBe(true);
    expect(raised[0]?.context).toBeUndefined();

    await asks.raise('lead', question('call_2', { text: '   ', options: [] }));
    expect(raised[1]?.title).toBe('A question for you');
    expect((raised[1] as { why: string }).why).toBe('A ferret asks: it needs your answer.');
    expect(raised[1]?.context).toBeUndefined();
  });
});

describe('who the card says is waiting', () => {
  const why = (card: RaiseInput | undefined) => (card as { why?: string } | undefined)?.why;

  test('is the ferret’s name as a person reads it, never its id', async () => {
    const { asks, raised } = board({}, {}, async ferret => (ferret === 'mxzj6ovx-050525da' ? 'derron' : undefined));
    await asks.raise('mxzj6ovx-050525da', question('call_1'));
    expect(why(raised[0])).toBe('Derron asks: Which mode?');
  });

  test('is "A ferret" when the name is unknown or cannot be read, and the raise still goes through', async () => {
    for (const nameOf of [
      async () => undefined,
      async () => '  ',
      async (): Promise<string> => Promise.reject(new Error('no roster')),
    ]) {
      const { asks, raised } = board({}, {}, nameOf);
      await asks.raise('mxzj6ovx-050525da', question('call_1'));
      expect(why(raised[0])).toBe('A ferret asks: Which mode?');
    }
  });

  test('a name that is too slow to read is no name: the card says "A ferret" and the raise is not held up', async () => {
    const timers: (() => void)[] = [];
    const port = board({}, {}, () => new Promise<string | undefined>(() => undefined));
    const asks = new QuestionAsks(port.port, undefined, () => new Promise<string | undefined>(() => undefined), {
      after: (_delay, fn) => {
        timers.push(fn);
        return () => undefined;
      },
    });
    const raising = asks.raise('mxzj6ovx-050525da', question('call_1'));
    await Promise.resolve();
    for (const fire of timers) fire();
    await raising;
    expect(why(port.raised[0])).toBe('A ferret asks: Which mode?');
  });

  test('the worst case still reads well: the longest name and the longest question, as the notice words ask', async () => {
    const worst = 'Aurelia the second of the very long name';
    const { asks, raised } = board({}, {}, async () => worst);
    await asks.raise('mxzj6ovx-050525da', question('call_1', { text: `${'A long question. '.repeat(80)}end` }));
    const card = raised[0] as unknown as { title: string; why: string; context?: string };
    expect(card.title.length).toBeLessThanOrEqual(50);
    checkNoticeWords({
      title: card.title,
      why: card.why,
      ...(card.context === undefined ? {} : { context: card.context }),
    });
  });

  test('a question with an id or a command in it gets a plain title and first line; its exact words follow in why', async () => {
    const text = 'Run `rm -rf build` for mxko2u9z-c3d4b16d?';
    const { asks, raised } = board({}, {}, async () => 'derron');
    await asks.raise('mxzj6ovx-050525da', question('call_1', { text }));
    const card = raised[0] as unknown as { title: string; why: string; context?: string };
    expect(card.title).toBe('A question for you');
    expect(card.why).toBe(`Derron asks you a question.\n\n${text}`);
    expect(card.context).toBeUndefined();
    await asks.raise('mxzj6ovx-050525da', question('call_2', { text, header: 'Cleanup' }));
    expect((raised[1] as unknown as { title: string }).title).toBe('Cleanup');
    // A commit is an id too.
    await asks.raise('mxzj6ovx-050525da', question('call_3', { text: 'Merge 3f9c2ab71d04 now?' }));
    expect((raised[2] as unknown as { title: string }).title).toBe('A question for you');
    // An id the title would cut in half is still an id.
    const long = 'Shall I remove the old worktree of 12345678-1234-4123-8123-123456789012 now?';
    await asks.raise('mxzj6ovx-050525da', question('call_4', { text: long }));
    expect((raised[3] as unknown as { title: string }).title).toBe('A question for you');
    expect((raised[3] as unknown as { why: string }).why).toContain(long);
    // So is one in the header, which is cut shorter still.
    await asks.raise(
      'mxzj6ovx-050525da',
      question('call_5', { text: 'Which one do you want?', header: '12345678-1234-4123-8123-123456789012' }),
    );
    expect((raised[4] as unknown as { title: string }).title).toBe('Which one do you want?');
  });

  test('a question too long even for why keeps the whole of it in the details', async () => {
    const { asks, raised } = board({}, {}, async () => undefined);
    await asks.raise('mxzj6ovx-050525da', question('call_1', { text: 'A long line of words. '.repeat(150) }));
    const card = raised[0] as unknown as { why: string; context?: string };
    expect(card.why.length).toBeLessThanOrEqual(2048);
    expect(card.why.endsWith('…')).toBe(true);
    expect(card.context).toBeDefined();
  });

  test('a rename or a retry raises under the same key, so the board keeps its one card', async () => {
    const names = ['derron', 'tanna'];
    const { asks, keys } = board({}, {}, async () => names.shift());
    await asks.raise('mxzj6ovx-050525da', question('call_1'));
    await asks.raise('mxzj6ovx-050525da', question('call_1'));
    expect(keys).toEqual([
      'conversation.question:mxzj6ovx-050525da:call_1',
      'conversation.question:mxzj6ovx-050525da:call_1',
    ]);
  });
});

describe('a close that comes while the ferret’s name is being read', () => {
  test('is not undone by the raise that was waiting for the name: no card is raised', async () => {
    let release: (name: string) => void = () => undefined;
    const hanging = new Promise<string | undefined>(resolve => {
      release = resolve;
    });
    const { asks, raised } = board({}, {}, async () => await hanging);
    const raising = asks.raise('lead', question('call_1'));
    await asks.close('lead', 'call_1', 'answered');
    release('derron');
    await raising;
    expect(raised).toEqual([]);
  });
});

describe('two raises of one question at once', () => {
  test('raise one card between them while the name is read', async () => {
    let release: (name: string) => void = () => undefined;
    const hanging = new Promise<string | undefined>(resolve => {
      release = resolve;
    });
    const { asks, raised } = board({}, {}, async () => await hanging);
    const both = Promise.all([asks.raise('lead', question('call_1')), asks.raise('lead', question('call_1'))]);
    release('derron');
    await both;
    expect(raised).toHaveLength(1);
  });
});

describe('a close that comes during a pass over several questions', () => {
  const keyOf = (ferret: string, toolUseId: string) => `conversation.question:${questionEntry(ferret, toolUseId)}`;
  const waitOn = (hangFor: string) => {
    let release: () => void = () => undefined;
    let started: () => void = () => undefined;
    const hanging = new Promise<undefined>(resolve => {
      release = () => resolve(undefined);
    });
    const begun = new Promise<void>(resolve => {
      started = resolve;
    });
    return {
      release: () => release(),
      begun,
      nameOf: async (ferret: string): Promise<string | undefined> => {
        if (ferret !== hangFor) return undefined;
        started();
        return await hanging;
      },
    };
  };

  test('a reconcile does not raise a question that was closed while it waited on another one’s name', async () => {
    const wait = waitOn('a');
    const { asks, keys } = board({}, {}, wait.nameOf);
    const reconciling = asks.reconcile(
      new Map([
        ['a', question('call_1')],
        ['b', question('call_2')],
      ]),
    );
    await wait.begun;
    await asks.close('b', 'call_2', 'answered');
    wait.release();
    await reconciling;
    expect(keys).toEqual([keyOf('a', 'call_1')]);
  });

  test('a settle does not retry a raise that was closed while it waited on an earlier one’s name', async () => {
    const wait = waitOn('a');
    let down = true;
    const raisedKeys: (string | undefined)[] = [];
    const { asks } = board(
      {},
      {
        raise: async (_input, meta) => {
          if (down) throw new Error('asks is down');
          raisedKeys.push(meta?.raiseKey);
          return 'A9' as AskId;
        },
      },
      async ferret => (down ? undefined : await wait.nameOf(ferret)),
    );
    for (const ferret of ['a', 'b']) await asks.raise(ferret, question('call_1')).catch(() => undefined);
    down = false;
    const settling = asks.settle();
    await wait.begun;
    await asks.close('b', 'call_1', 'answered');
    wait.release();
    await settling;
    expect(raisedKeys).toEqual([keyOf('a', 'call_1')]);
  });
});

describe('closing a question’s card', () => {
  test('closes every open card of that exact question as withdrawn, with a note when the owner answered in the chat', async () => {
    const { asks, closed } = board({ A5: 'conversation.question:lead:call_1' });
    await asks.close('lead', 'call_1', 'answered');
    expect(closed).toEqual([{ id: 'A5', input: { reason: 'withdrawn', note: 'Answered in the ferret’s own chat.' } }]);
    await asks.close('lead', 'call_1', 'withdrawn');
    expect(closed[1]?.input).toEqual({ reason: 'withdrawn' });
  });

  test('a close Asks could not make throws, stays owed, and is made on the next settle', async () => {
    let down = true;
    const { asks, closed } = board(
      { A5: 'conversation.question:lead:call_1' },
      {
        close: async (id, input) => {
          if (down) throw new Error('asks is down');
          closed.push({ id: String(id), input });
        },
      },
    );
    await expect(asks.close('lead', 'call_1', 'withdrawn')).rejects.toThrow('asks is down');
    await asks.settle();
    expect(closed).toEqual([]);
    down = false;
    await asks.settle();
    expect(closed.map(each => each.id)).toEqual(['A5']);
    await asks.settle();
    expect(closed).toHaveLength(1);
  });
});

describe('reconciling the cards with the stored questions', () => {
  test('closes a card of this plugin whose question is gone, leaves the others, and raises every stored question', async () => {
    const { asks, closed, raised, reads } = board({
      A1: 'conversation.question:lead:kept',
      A2: 'conversation.question:lead:gone',
      A3: 'conversation.question:lead:gone-task',
      A4: 'board.gate:F1:plan:1',
    });
    await asks.reconcile(new Map([['lead', question('kept')]]));
    // Two pages of open cards were read; a card about a task is not a question's.
    expect(reads).toEqual([undefined, 'p2']);
    expect(closed.map(each => each.id)).toEqual(['A2']);
    expect(raised).toHaveLength(1);
  });

  test('a card that cannot be closed is owed and does not hold up the pass; a raise that cannot be made throws', async () => {
    const stuck = board(
      { A1: 'conversation.question:lead:gone' },
      {
        close: async () => {
          throw new Error('asks is down');
        },
      },
    );
    await stuck.asks.reconcile(new Map());
    expect(stuck.raised).toEqual([]);

    const down = board(
      {},
      {
        raise: async () => {
          throw new Error('asks is down');
        },
      },
    );
    await expect(down.asks.reconcile(new Map([['lead', question('kept')]]))).rejects.toThrow('asks is down');
  });
});

describe('a raise Asks could not take', () => {
  test('is an unreachable Asks, not a refusal: it throws, nothing waits and nothing is said', async () => {
    const said: string[] = [];
    const port: QuestionAsksPort = {
      raise: async () => {
        throw new Error('asks is down');
      },
      find: async () => page([]),
      show: async () => undefined,
      close: async () => {},
    };
    const asks = new QuestionAsks(port, (ferret, _error, outcome) => void said.push(`${ferret}:${outcome}`));

    await expect(asks.raise('lead', question('call_1'))).rejects.toThrow('asks is down');
    expect(asks.waiting).toBe(0);
    expect(said).toEqual([]);
  });
});

describe('the kind a question is raised under', () => {
  test('is one the first page counts as a question (form with a pick or a box, reply when the board cannot hold the form)', async () => {
    const { asks, raised } = board({});
    await asks.raise('lead', question('call_form'));
    await asks.raise('lead', question('call_blank', { options: [] }));
    // More fields than a form holds: the card is an open question, which the owner still answers.
    await asks.raise(
      'lead',
      question('call_wide', {
        more: Array.from({ length: 40 }, (_, at) => ({
          text: `Question ${String(at)}?`,
          options: [],
          multiple: false,
        })),
      }),
    );
    expect(raised.map(input => input.kind)).toEqual(['form', 'form', 'reply']);
    for (const input of raised) expect(OWNER_QUESTION_KINDS).toContain(input.kind as never);
  });
});
