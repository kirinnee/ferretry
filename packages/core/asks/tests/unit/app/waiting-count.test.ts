import { describe, expect, it } from 'bun:test';
import { waitingCount } from '../../../app/features/requests/waiting-count.ts';

const some = (...ids: string[]) => ids.map(id => ({ id }));

describe('the one count of what waits on the owner', () => {
  it('with the Agenda on counts the Requests alone: the asks and questions are the Agenda’s number', () => {
    expect(waitingCount({ requests: some('A1', 'A2'), asks: some('A3', 'A4'), questions: 5, agendaOn: true })).toBe(2);
  });

  it('with the Agenda off adds the questions and the asks, and counts an ask that is a Request once', () => {
    expect(waitingCount({ requests: some('A1', 'A2'), asks: some('A2', 'A3'), questions: 3, agendaOn: false })).toBe(
      2 + 1 + 3,
    );
  });

  it('is nothing when nothing waits', () => {
    expect(waitingCount({ requests: [], asks: [], questions: 0, agendaOn: false })).toBe(0);
    expect(waitingCount({ requests: [], asks: [], questions: 0, agendaOn: true })).toBe(0);
  });
});
