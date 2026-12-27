import { describe, expect, test } from 'bun:test';
import type { PermissionParams } from '../../contract/index.ts';
import type { SavedAsk } from '../../contract/run.ts';
import { askLine, type AskLine, MAX_ASKS } from '../../daemon/lib/ask-line.ts';
import { holdRequest } from '../../daemon/lib/permission.ts';

const params = (title: string): PermissionParams =>
  ({
    sessionId: 's',
    toolCall: { toolCallId: `t-${title}`, title, kind: 'execute', rawInput: { cmd: title } },
    options: [
      { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
      { optionId: 'no', name: 'Deny', kind: 'reject_once' },
    ],
  }) as PermissionParams;

/** One question: the agent's id `rpc`, the card id `card-<rpc>`. */
const ask = (rpc: string | number, over: Partial<SavedAsk> = {}): SavedAsk => ({
  request: holdRequest(rpc, `card-${rpc}`, params(`run ${rpc}`), 'fake-acp', text => text, `tool-${rpc}`),
  forExtension: false,
  answering: false,
  ...over,
});

const added = (line: AskLine, next: SavedAsk): AskLine => {
  const result = line.add(next);
  if (typeof result === 'string') throw new Error(`not added: ${result}`);
  return result;
};
const lineOf = (...rpcs: readonly (string | number)[]): AskLine =>
  rpcs.reduce<AskLine>((line, rpc) => added(line, ask(rpc)), askLine());
const cards = (line: AskLine): string[] => line.all().map(open => open.request.requestId);

describe('questions line up', () => {
  test('an empty line has no head; questions join the end in order and the head is the first', () => {
    expect(askLine().head).toBeUndefined();
    expect(askLine().length).toBe(0);
    const line = lineOf(1, 2, 3);
    expect(line.length).toBe(3);
    expect(line.head?.request.requestId).toBe('card-1');
    expect(cards(line)).toEqual(['card-1', 'card-2', 'card-3']);
  });

  test('adding answers a new line and leaves the old one as it was', () => {
    const before = lineOf(1);
    added(before, ask(2));
    expect(cards(before)).toEqual(['card-1']);
  });

  test('sixteen wait; the seventeenth is full, as a second one was refused before', () => {
    const line = lineOf(...Array.from({ length: MAX_ASKS }, (_, index) => index + 1));
    expect(line.length).toBe(16);
    expect(line.add(ask(99))).toBe('full');
  });

  test('the same request of the agent twice is known: no second card', () => {
    const line = lineOf(1, 2);
    expect(line.add(ask(1, { request: ask(1).request }))).toBe('known');
    expect(line.add({ ...ask(1), request: { ...ask(1).request, requestId: 'another-card' } })).toBe('known');
  });

  test('the same card id is known too (a card id is never used twice)', () => {
    expect(lineOf(1).add({ ...ask(2), request: { ...ask(2).request, requestId: 'card-1' } })).toBe('known');
  });

  test('a full line still says known for a request it has seen, never full', () => {
    const line = lineOf(...Array.from({ length: MAX_ASKS }, (_, index) => index + 1));
    expect(line.add(ask(3))).toBe('known');
  });

  test('a number and a string with the same text are two different requests of the agent', () => {
    expect(typeof lineOf(1).add({ ...ask('1'), request: { ...ask('1').request, requestId: 'card-text' } })).toBe(
      'object',
    );
  });
});

describe('one card at a time: a yes never falls on the next one', () => {
  test('only the head can be answered; another card, or none, is gone', () => {
    const line = lineOf(1, 2);
    expect(line.answering('card-2')).toBe('gone');
    expect(line.answering('card-9')).toBe('gone');
    expect(askLine().answering('card-1')).toBe('gone');
  });

  test('answering marks the head, not the others, and says nothing of which answer', () => {
    const next = lineOf(1, 2).answering('card-1');
    if (next === 'gone') throw new Error('gone');
    expect(next.all().map(open => open.answering)).toEqual([true, false]);
    expect(Object.keys(next.all()[0] as SavedAsk).sort()).toEqual(['answering', 'forExtension', 'request']);
  });

  test('a second answer to the card already being answered is gone: one answer goes out', () => {
    const first = lineOf(1).answering('card-1');
    if (first === 'gone') throw new Error('gone');
    expect(first.answering('card-1')).toBe('gone');
  });

  test('after the answered card settles, the next one is the head and its own card id is the one that answers it', () => {
    const first = lineOf(1, 2).answering('card-1');
    if (first === 'gone') throw new Error('gone');
    const next = first.settle('card-1');
    expect(next.head?.request.requestId).toBe('card-2');
    expect(next.head?.answering).toBe(false);
    expect(next.answering('card-1')).toBe('gone');
    expect(typeof next.answering('card-2')).toBe('object');
  });

  test('reopen after a join lets the person answer again; on a head not being answered, or an empty line, it changes nothing', () => {
    const first = lineOf(1, 2).answering('card-1');
    if (first === 'gone') throw new Error('gone');
    const reopened = first.reopen();
    expect(reopened.all().map(open => open.answering)).toEqual([false, false]);
    expect(typeof reopened.answering('card-1')).toBe('object');
    const plain = lineOf(1);
    expect(plain.reopen()).toBe(plain);
    expect(plain.reopen('note')).toBe(plain);
    const empty = askLine();
    expect(empty.reopen()).toBe(empty);
  });
});

describe('the card says it was not sure', () => {
  const answered = (line: AskLine): AskLine => {
    const next = line.answering('card-1');
    if (next === 'gone') throw new Error('gone');
    return next;
  };
  const questionOf = (line: AskLine): unknown =>
    (line.head?.request.view as { question?: unknown } | undefined)?.question;

  test('a note goes in front of the question, cut to what a card allows; without one the card is as it was', () => {
    const line = answered(lineOf(1));
    const before = questionOf(line) as string;
    expect(questionOf(line.reopen())).toBe(before);
    expect(questionOf(line.reopen('Not sure.'))).toBe(`Not sure. ${before}`.slice(0, 300));
    expect((questionOf(line.reopen('x'.repeat(400))) as string).length).toBe(300);
  });

  test('a view with no question, or one that is no object, is left as it is', () => {
    const base = ask(1);
    for (const view of [{ id: 'card-1' }, 'text', null, ['list']]) {
      const odd: SavedAsk = { ...base, answering: true, request: { ...base.request, view } as never };
      expect(askLine([odd]).reopen('note').head?.request.view).toEqual(view as never);
    }
  });
});

describe('questions leave the line', () => {
  test('a question leaves wherever it stands; an unknown card changes nothing', () => {
    const line = lineOf(1, 2, 3);
    expect(cards(line.settle('card-2'))).toEqual(['card-1', 'card-3']);
    expect(cards(line.settle('card-1'))).toEqual(['card-2', 'card-3']);
    expect(line.settle('card-9')).toBe(line);
  });

  test('clear empties the line (Stop, the end of the prompt or of the agent); an empty line stays the same line', () => {
    expect(lineOf(1, 2).clear().length).toBe(0);
    expect(lineOf(1, 2).clear().head).toBeUndefined();
    const empty = askLine();
    expect(empty.clear()).toBe(empty);
  });

  test('a request that left the line is not held back: the runner closes the message and moves the place, so it is not read again', () => {
    const line = lineOf(1).settle('card-1');
    expect(typeof line.add(ask(1))).toBe('object');
    expect(typeof lineOf(1, 2).clear().add(ask(2))).toBe('object');
  });
});

describe('read again from the run file', () => {
  test('the line comes back as saved, and the card keeps its id (no second card)', () => {
    const saved = lineOf(1, 2).all();
    const back = askLine(saved);
    expect(cards(back)).toEqual(['card-1', 'card-2']);
    expect(back.add(ask(1))).toBe('known');
  });

  test('an answer on its way is read as it was: the head is answering', () => {
    const first = lineOf(1).answering('card-1');
    if (first === 'gone') throw new Error('gone');
    expect(askLine(first.all()).head?.answering).toBe(true);
  });

  test('a damaged file cannot make the line longer than sixteen, double a request or let a later card be answering', () => {
    const many = askLine(Array.from({ length: 20 }, (_, index) => ask(index + 1)));
    expect(many.length).toBe(MAX_ASKS);
    const twice = askLine([ask(1), ask(1), ask(2, { answering: true })]);
    expect(cards(twice)).toEqual(['card-1', 'card-2']);
    expect(twice.all().map(open => open.answering)).toEqual([false, false]);
    expect(askLine([ask(1, { answering: true })]).head?.answering).toBe(true);
    expect(askLine([]).length).toBe(0);
    expect(askLine([]).all()).toEqual([]);
    expect(askLine([]).settle('card-1')).toBe(askLine([]).clear());
  });

  test('an ask for an extension request keeps its mark over a restart', () => {
    const back = askLine(askLine([ask(1, { forExtension: true })]).all());
    expect(back.head?.forExtension).toBe(true);
  });
});
