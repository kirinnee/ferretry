import { describe, expect, test } from 'bun:test';
import { ACK_AFTER_MS, ACK_WORD, type AckDeps, createAck } from '../../../app/lib/voice-mode/ack.ts';

/** V5: if no line has started 1.5 s after the machine says `sent`, the reply voice says one short word. */

const rig = (over: { busy?: () => boolean; say?: AckDeps['say'] } = {}) => {
  let now = 0;
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  const said: string[] = [];
  const ack = createAck({
    after: (fn, ms) => {
      const timer = { at: now + ms, fn, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    busy: over.busy ?? (() => false),
    say:
      over.say ??
      (word => {
        said.push(word);
        return { lineId: 7 };
      }),
  });
  return {
    ack,
    said,
    advance(ms: number) {
      now += ms;
      for (const timer of timers) {
        if (timer.live && timer.at <= now) {
          timer.live = false;
          timer.fn();
        }
      }
    },
  };
};

describe('the spoken ack', () => {
  test('no line by 1.5 s → one short word', () => {
    const r = rig();
    r.ack.sent('s:1');
    r.advance(ACK_AFTER_MS - 1);
    expect(r.said).toEqual([]);
    r.advance(1);
    expect(r.said).toEqual([ACK_WORD]);
  });

  test('a line at 1.2 s → no ack', () => {
    const r = rig();
    r.ack.sent('s:1');
    r.advance(1_200);
    r.ack.lineStarted(3);
    r.advance(1_000);
    expect(r.said).toEqual([]);
  });

  test('never twice for one turn, even when the machine repeats the send', () => {
    const r = rig();
    r.ack.sent('s:1');
    r.advance(ACK_AFTER_MS);
    r.ack.sent('s:1');
    r.advance(ACK_AFTER_MS);
    expect(r.said).toHaveLength(1);
    r.ack.sent('s:2');
    r.advance(ACK_AFTER_MS);
    expect(r.said).toHaveLength(2);
  });

  test('never while something is being said', () => {
    const r = rig({ busy: () => true });
    r.ack.sent('s:1');
    r.advance(ACK_AFTER_MS * 2);
    expect(r.said).toEqual([]);
  });

  test('the ack is not the ferret’s words: its own line starting does not count, another line does', () => {
    const r = rig();
    r.ack.sent('s:1');
    r.advance(ACK_AFTER_MS);
    // The ack (line 7) starts to sound: a NEW turn's wait must not be cancelled by it.
    r.ack.sent('s:2');
    r.ack.lineStarted(7);
    r.advance(ACK_AFTER_MS);
    expect(r.said).toHaveLength(2);
    // A line of the ferret's (line 9) does cancel a wait.
    r.ack.sent('s:3');
    r.ack.lineStarted(9);
    r.advance(ACK_AFTER_MS);
    expect(r.said).toHaveLength(2);
  });

  test("a line handed over WHILE the ack is being said (the voice announces it first) is the ack's own and cancels nothing", () => {
    let hand: (id: number) => void = () => undefined;
    const r = rig({
      say: word => {
        r.said.push(word);
        hand(7);
        return { lineId: 7 };
      },
    });
    hand = id => r.ack.lineStarted(id);
    r.ack.sent('s:1');
    r.advance(ACK_AFTER_MS);
    r.ack.sent('s:2');
    r.advance(ACK_AFTER_MS);
    expect(r.said).toEqual([ACK_WORD, ACK_WORD]);
  });

  test('the person talking again takes the wait back; so does leaving', () => {
    const r = rig();
    r.ack.sent('s:1');
    r.ack.personSpeaking();
    r.advance(ACK_AFTER_MS);
    r.ack.sent('s:2');
    r.ack.dispose();
    r.advance(ACK_AFTER_MS);
    expect(r.said).toEqual([]);
  });

  test('a voice that cannot take the word says nothing and breaks nothing', () => {
    const r = rig({ say: () => undefined });
    r.ack.sent('s:1');
    r.advance(ACK_AFTER_MS);
    r.ack.lineStarted(1);
    expect(r.said).toEqual([]);
  });
});
