import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { decidedLine, heldBack } from '../../../../app/chat/decided-line.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import { ferretryFeatureOf } from '../../../../app/composer/ferretry-sender.ts';

/** The sentences the Board and the GitHub question really send: their own rows hold them to this file. */
const LINES = JSON.parse(readFileSync(new URL('../../../support/told-lines.json', import.meta.url), 'utf8')) as Record<
  string,
  { readonly sendId: string; readonly message: string; readonly chat: string; readonly held?: string }
>;
const lineOf = (name: string) => {
  const line = LINES[name];
  if (line === undefined) throw new Error(`no line: ${name}`);
  return line;
};
const YES = lineOf('a yes to a plan').message;
const send = (over: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId: 'tell:board:spec-answer-7',
  acceptedAt: '2026-12-30T12:00:00.000Z',
  message: YES,
  attachmentIds: [],
  fate: 'delivered',
  ...over,
});
const read = (over: Partial<LedgerSendRecord> = {}) => [decidedLine(send(over)), ferretryFeatureOf(send(over))];

describe('what the owner decided or wrote', () => {
  for (const [name, { sendId, message, chat, held }] of Object.entries(LINES))
    it(`is theirs, in their words, and all of them: ${name}`, () => {
      expect(read({ sendId, message })).toEqual([chat, undefined]);
      expect(heldBack(send({ sendId, message }))).toBe(held);
    });

  it('keeps their words when more comments came while the line waited', () => {
    const { message, chat } = lineOf('a yes to a design with words and comments');
    const joins = '\nThe owner also wrote comments on the design of &F1: fy task comments F1';
    expect(decidedLine(send({ message: message + joins }))).toBe(
      `${chat}\n\nYou also wrote comments on the design of &F1`,
    );
  });

  it('keeps all there is of a line that was too long and was cut', () => {
    const cutAfter = (name: string, words: string): string => {
      const { message } = lineOf(name);
      return `${message.slice(0, message.indexOf(words) + words.length)}\n(cut here: all their words stand on the task: fy task show F1)`;
    };
    expect(decidedLine(send({ message: cutAfter('a yes to a plan with words', '> With a list.') }))).toBe(
      'You approved the plan of &F1:\n\nWith a list.…',
    );
    expect(decidedLine(send({ message: cutAfter('a change of a plan', 'version. Plea') }))).toBe(
      'You asked for changes to the plan of &F1:\n\nSmaller. Write a new version. Plea…',
    );
    expect(decidedLine(send({ message: cutAfter('comments on a design', 'Paint it green.') }))).toBe(
      'You wrote 2 comments on the design of &F1:\n\n1. &F1/start, at “the red door”: Paint it green.…',
    );
  });
});

describe('a line Ferretry worded for the owner', () => {
  it('is the Agenda’s when nothing in it is theirs, never on their side', () => {
    expect(read({ message: 'The task &F1 waits for its merge.' })).toEqual([undefined, 'Agenda']);
    expect(read({ sendId: 'tell:asks:closed-T4', message: 'The owner closed ^T4.' })).toEqual([undefined, 'Agenda']);
    expect(read({ sendId: 'tell:asks:x' })).toEqual([undefined, 'Agenda']);
    const once =
      'The person allowed it once: your question ^A5 (Close it?). Run the same command again within 5 minutes.';
    expect(read({ sendId: 'tell:git-accounts:gh-ask-A5', message: once })).toEqual([undefined, 'Agenda']);
  });

  it('is known by the id, never the words: the same sentence typed, or from a ferret, stays as it was', () => {
    expect(read({ sendId: 'send-1' })).toEqual([undefined, undefined]);
    expect(heldBack(send({ sendId: 'send-1', message: lineOf('a yes to a design whose task stays').message }))).toBe(
      undefined,
    );
    expect(read({ from: 'f-wren' })).toEqual([undefined, undefined]);
    expect(read({ sendId: 'send-1', by: { kind: 'ferretry', feature: 'Board' } })).toEqual([undefined, 'Board']);
    expect([decidedLine(undefined), ferretryFeatureOf(undefined)]).toEqual([undefined, undefined]);
  });
});
