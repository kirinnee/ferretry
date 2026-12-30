/**
 * What a reply tells its ferret, for both sides of the line: the id by the round, whom it goes to, and when two texts of one reply say the same.
 * That the device's words ARE the machine's is walked over the real store in `daemon/topics/reply-told-machine.test.ts`.
 */
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  agendaAnswerId,
  answerSendId,
  moreSendId,
  moreText,
  nothingPressed,
  type RepliedRound,
  sameReplyWords,
  toldFerret,
  toldOfReply,
} from '../../../contract/v2/index.ts';

const ROUND: RepliedRound = {
  id: 'A5',
  title: 'Which bed first',
  kind: 'agenda',
  raisedBy: 'agent',
  from: 'f-wren',
  rounds: [
    {
      action: {
        type: 'choice',
        recommended: 'ferns',
        why: 'They are dry.',
        options: [
          { id: 'roses', label: 'Roses' },
          { id: 'ferns', label: 'Ferns' },
        ],
      },
    },
  ],
};

describe('the id of an answer', () => {
  test('is the one node:crypto gives, for fixed examples, so a page with no node knows it too', () => {
    for (const [agenda, round] of [
      ['A5', 0],
      ['A5', 1],
      ['A12', 0],
      ['A999999', 41],
    ] as const)
      expect(agendaAnswerId(agenda, round) as string).toBe(
        `an_${createHash('sha256').update(`agenda\u0000${agenda}\u0000${round}`).digest('hex').slice(0, 24)}`,
      );
    expect(answerSendId(agendaAnswerId('A5', 0))).toBe('deliver:an_2715926a3739fd57993dd00f');
  });

  test('is made from the round as it was READ: one round more is another id', () => {
    const reply = { type: 'choice', choice: 'ferns' } as const;
    const first = toldOfReply(ROUND, reply);
    const second = toldOfReply({ ...ROUND, rounds: [...ROUND.rounds, ...ROUND.rounds] }, reply);
    expect(first?.id).toBe(answerSendId(agendaAnswerId('A5', 0)));
    expect(second?.id).toBe(answerSendId(agendaAnswerId('A5', 1)));
  });

  test('of one more line is the line’s own request on that item', () => {
    expect(moreSendId('A5', 'req-1')).toBe('more:A5/req-1');
    expect(moreText('A5', 'and the gate')).toBe('^A5 and the gate');
  });
});

describe('whom an answer goes to', () => {
  const done = { effect: 'done' } as const;
  test('a ferret’s own item: that ferret; an item no ferret raised, or with none: nobody', () => {
    expect(toldFerret({ raisedBy: 'agent', from: 'f-wren', kind: 'agenda' }, done)).toBe('f-wren');
    expect(toldFerret({ raisedBy: 'daemon', from: 'f-wren', kind: 'agenda' }, done)).toBeUndefined();
    expect(toldFerret({ raisedBy: 'agent', from: null, kind: 'agenda' }, done)).toBeUndefined();
  });

  test('a bare Got it on a notice is told to nobody, one with words is', () => {
    expect(toldFerret({ raisedBy: 'agent', from: 'f-wren', kind: 'notice' }, done)).toBeUndefined();
    expect(toldFerret({ raisedBy: 'agent', from: 'f-wren', kind: 'notice' }, { ...done, text: 'thanks' })).toBe(
      'f-wren',
    );
  });

  test('a Later, an item of the program, and a yes after the default has run have no words known here', () => {
    expect(toldOfReply(ROUND, { type: 'later' })).toBeUndefined();
    expect(toldOfReply({ ...ROUND, raisedBy: 'daemon' }, { type: 'choice', choice: 'ferns' })).toBeUndefined();
    expect(toldOfReply({ ...ROUND, expired: true }, { type: 'choice', choice: 'ferns' })).toBeUndefined();
    expect(toldOfReply({ ...ROUND, rounds: [] }, { type: 'choice', choice: 'ferns' })).toBeUndefined();
  });

  test('the typed word of a risky yes is never among the words', () => {
    expect(toldOfReply(ROUND, { type: 'choice', choice: 'ferns', match: 'DELETE' })?.text).not.toContain('DELETE');
  });
});

describe('whether two texts of one reply say the same', () => {
  const text = (reply: Parameters<typeof toldOfReply>[1]): string => toldOfReply(ROUND, reply)?.text ?? '';
  const ferns = text({ type: 'choice', choice: 'ferns', text: 'but only the front row' });

  test('the same words, also with the machine’s own line below them', () => {
    expect(sameReplyWords(ferns, ferns)).toBe(true);
    expect(sameReplyWords(ferns, `${ferns}\n${nothingPressed(2)}`)).toBe(true);
  });

  test('another pick, other words or another item are not the same', () => {
    expect(sameReplyWords(ferns, text({ type: 'choice', choice: 'roses', text: 'but only the front row' }))).toBe(
      false,
    );
    expect(sameReplyWords(ferns, text({ type: 'choice', choice: 'ferns' }))).toBe(false);
    expect(sameReplyWords(ferns, ferns.replace('^A5', '^A6'))).toBe(false);
    expect(sameReplyWords('some words', 'other words')).toBe(false);
  });

  test('of a burst the machine sends as one turn, the first reply counts', () => {
    expect(sameReplyWords(ferns, `${ferns}\n\nThe owner answered ^A6 (Next): done`)).toBe(true);
  });
});
