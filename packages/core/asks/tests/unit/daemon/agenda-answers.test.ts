import { describe, expect, test } from 'bun:test';
import { agendaAnswerId, pendingOf, roundsIn, sameReply } from '../../../daemon/lib/agenda-answers.ts';

describe('one answer per round', () => {
  test('the answer id is made from the agenda and the round, never from a request', () => {
    expect(agendaAnswerId('A1', 0)).toBe(agendaAnswerId('A1', 0));
    expect(agendaAnswerId('A1', 0)).not.toBe(agendaAnswerId('A1', 1));
    expect(agendaAnswerId('A1', 0)).not.toBe(agendaAnswerId('A2', 0));
    expect(agendaAnswerId('A1', 0)).toMatch(/^an_[0-9a-f]{24}$/u);
  });

  test('two replies are the same when they say the same, whatever version they were read at or the order of a form’s fields', () => {
    expect(
      sameReply({ effect: 'choose', choice: 'now', version: 1 }, { effect: 'choose', choice: 'now', version: 7 }),
    ).toBe(true);
    expect(sameReply({ effect: 'choose', choice: 'now' }, { effect: 'choose', choice: 'monday' })).toBe(false);
    expect(sameReply({ effect: 'done' }, { effect: 'done', text: 'x' })).toBe(false);
    expect(
      sameReply(
        { effect: 'done', values: { a: '1', b: ['x', 'y'] } },
        { effect: 'done', values: { b: ['x', 'y'], a: '1' } },
      ),
    ).toBe(true);
    expect(
      sameReply({ effect: 'done', values: { a: '1', b: '2' } }, { effect: 'done', values: { a: '1', b: '3' } }),
    ).toBe(false);
    expect(sameReply({ effect: 'done', values: { a: '1' } }, { effect: 'done' })).toBe(false);
  });

  test('a stored mark reads back, and a round count reads a document', () => {
    expect(pendingOf(null)).toBeUndefined();
    expect(pendingOf('{"answerId":"an_x"}')).toEqual({ answerId: 'an_x' } as never);
    expect(roundsIn('{"rounds":[{},{}]}')).toBe(2);
  });
});
