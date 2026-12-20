import { describe, expect, test } from 'bun:test';
import { StopNote } from '../../../daemon/lib/stream/stop-note.ts';
import { WorkInterrupts } from '../../../daemon/lib/stream/work-interrupts.ts';

/** The send of a turn whose OWN stop is still owed is a send-now only for a VOUCHED stop the page did not interrupt first (review 3919, P0-2). */
const note = () => {
  const interrupts = new WorkInterrupts();
  return { stop: new StopNote({ onCut: () => () => undefined }, () => true, interrupts), interrupts };
};

describe('StopNote.owedNow', () => {
  test('a vouched stop owed for the turn: its send is a send-now, once claimed for the turn', () => {
    const { stop, interrupts } = note();
    stop.stopped(3, true, false, false, true);
    expect(stop.owedNow(3)).toEqual({ now: true });
    expect(interrupts.claimNow(3)).toBe(false); // recorded as stopped now: the claim is taken once
  });

  test('an UNVOUCHED stop owed for the turn: a plain send', () => {
    const { stop } = note();
    stop.stopped(3, true, false, false, false);
    expect(stop.owedNow(3)).toBeUndefined();
  });

  test('another turn’s send is plain, whatever is owed', () => {
    const { stop } = note();
    stop.stopped(3, true, false, false, true);
    expect(stop.owedNow(4)).toBeUndefined();
  });

  test('nothing owed: a plain send', () => {
    expect(note().stop.owedNow(3)).toBeUndefined();
  });

  test('the page interrupted that turn first: a plain send (one turn, one interrupt)', () => {
    const { stop, interrupts } = note();
    stop.stopped(3, true, false, false, true);
    interrupts.pageInterrupted(3);
    expect(stop.owedNow(3)).toBeUndefined();
  });
});

describe('StopNote.owedNow takes the stop at once (review 3919 round 2)', () => {
  test('after the send-now is picked the stop is no longer owed: the timer finds nothing to send', () => {
    const { stop } = note();
    stop.stopped(3, true, false, false, true);
    expect(stop.owes(3)).toBe(true);
    expect(stop.owedNow(3)).toEqual({ now: true });
    expect(stop.owes(3)).toBe(false);
  });

  test('a send that fails gives it back: owed again, and its retry is PLAIN (the Mailbox may have pressed stop already: round 3)', () => {
    const { stop, interrupts } = note();
    stop.stopped(3, true, false, false, true);
    expect(stop.owedNow(3)).toEqual({ now: true });
    stop.giveBack();
    expect(stop.owes(3)).toBe(true);
    expect(stop.owedNow(3)).toBeUndefined();
    expect(stop.claimNow(3)).toBe(false);
    expect(interrupts.claimNow(3)).toBe(false);
  });

  test('a note that does not wait never uses up the turn’s one claim', () => {
    const { stop } = note();
    stop.stopped(3, true, false, false, true);
    expect(stop.noteNow()).toBeUndefined(); // a plain note
    expect(stop.claimNow(3)).toBe(true); // the stop itself still goes as the send-now
    expect(stop.claimNow(3)).toBe(false); // once
  });

  test('a plain send takes nothing', () => {
    const { stop } = note();
    stop.stopped(3, true, false, false, false);
    stop.owedNow(3);
    expect(stop.owes(3)).toBe(true);
  });
});
