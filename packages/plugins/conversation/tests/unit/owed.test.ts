import { describe, expect, test } from 'bun:test';
import { OwedFold } from '../../daemon/delivery/lib/owed.ts';

const at = (clock: string): string => `2027-01-01T${clock}:00.000Z`;
let made = 0;
const letter = (from: string, clock: string, more: Record<string, unknown> = {}) => {
  made += 1;
  return {
    v: 1,
    kind: 'enqueued',
    at: at(clock),
    message: { id: `m${made}`, sender: 'agent', from, fromName: from.slice(2), label: 'action', text: 'which sha do I read', ...more },
  };
};
const sent = (to: string, clock: string) => ({ at: at(clock), to, message: 'm' });
const owed = (queued: readonly unknown[], out: readonly unknown[] = [], done?: Record<string, string>) => {
  const fold = new OwedFold(done);
  for (const line of queued) fold.queued(line);
  for (const line of out) fold.sent(line);
  return fold.owed();
};

describe('whom a ferret may owe a word', () => {
  test('one line a sender: how many letters since the last word, and the oldest', () => {
    const open = owed([letter('f-nova', '12:00'), letter('f-nova', '15:12', { label: 'blocker' }), letter('f-nova', '15:30'), letter('f-ada', '14:00')], [sent('f-nova', '13:00')]);
    expect(open).toEqual([
      { from: 'f-ada', name: 'ada', letters: 1, oldest: { kind: 'action', at: at('14:00'), words: 'which sha do I read' }, newestAt: at('14:00') },
      { from: 'f-nova', name: 'nova', letters: 2, oldest: { kind: 'blocker', at: at('15:12'), words: 'which sha do I read' }, newestAt: at('15:30') },
    ]);
  });

  test('an fyi, a person, a part of Ferretry, a letter taken back and a broken line owe nothing; a question does, whatever it is called', () => {
    const back = letter('f-nova', '12:00');
    expect(
      owed([
        letter('f-nova', '12:00', { label: 'fyi' }),
        letter('f-nova', '12:00', { sender: 'human' }),
        letter('f-nova', '12:00', { from: undefined }),
        back,
        { kind: 'moved', at: at('12:01'), id: back.message.id, state: 'cancelled' },
        null,
        7,
        { kind: 'enqueued' },
      ]),
    ).toEqual([]);
    expect(owed([letter('f-nova', '12:00', { label: 'fyi', replyExpected: true })])[0]?.oldest.kind).toBe('question');
  });

  test('a word takes the line away and a new letter brings it back', () => {
    const queued = [letter('f-nova', '12:00')];
    expect(owed(queued, [sent('f-nova', '12:30'), sent('f-nova', '12:10'), { to: 3 }, null])).toEqual([]);
    expect(owed([...queued, letter('f-nova', '12:40')], [sent('f-nova', '12:30')])).toHaveLength(1);
  });

  test('a blocker minutes before a word about something else stays, and says when that word went out', () => {
    const queued = [letter('f-brin', '15:00', { label: 'blocker', text: 'may I push' })];
    expect(owed(queued, [sent('f-brin', '15:05')])).toMatchObject([
      { from: 'f-brin', letters: 1, oldest: { kind: 'blocker', words: 'may I push' }, wroteAt: at('15:05') },
    ]);
    // Ten minutes later it counts as read, and an action is never held so.
    expect(owed(queued, [sent('f-brin', '15:10')])).toEqual([]);
    expect(owed([letter('f-brin', '15:00')], [sent('f-brin', '15:05')])).toEqual([]);
  });

  test('what the ferret itself called done is gone up to that moment', () => {
    const queued = [letter('f-brin', '15:00', { label: 'blocker' })];
    expect(owed(queued, [sent('f-brin', '15:05')], { 'f-brin': at('15:06') })).toEqual([]);
    expect(owed([...queued, letter('f-brin', '16:00')], [], { 'f-brin': at('15:06') })).toMatchObject([{ letters: 1 }]);
  });

  test('a long letter shows its first words', () => {
    expect(owed([letter('f-nova', '12:00', { text: 'ä'.repeat(4_000) })])[0]?.oldest.words).toBe('ä'.repeat(90));
  });
});
