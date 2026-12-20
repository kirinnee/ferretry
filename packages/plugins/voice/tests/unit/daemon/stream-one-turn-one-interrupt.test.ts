import { describe, expect, test } from 'bun:test';
import { encodeInterruptedFrame } from '../../../contract/index.ts';
import { ENROL_FULL, ENROL_SHORT, oneTurn, SCENES } from '../../support/daemon/one-interrupt.ts';

/**
 * ONE SPOKEN TURN IS AT MOST ONE WORK INTERRUPT (review round 4 of the page's work stop). Two probes ended the ferret's work TWICE, the
 * second time the REPLACEMENT work the first interrupt had let start: the page interrupts on a turn's interim words, and the machine's
 * vouched send-now on its final words. Now whoever acts first for a turn is the only one: the page tells the machine over the stream
 * (`interrupted`), and the machine tells the page in the snapshot (`speaker.stoppedNow`). The REAL page wiring, `VoiceStream` and send
 * adapter against a ferret that stays busy; the assertion is the ferret's turn, in the three places a stop can fall.
 */

describe('probe 1: locked, an interim "Stop, wait there." interrupts on the page, the same turn finalises as "Stop."', () => {
  test.each(SCENES)('%s: the work was interrupted ONCE and the replacement work survives', async scene => {
    const t = await oneTurn({ said: call => (call === 0 ? 'Stop, wait there.' : 'Stop.'), enrolMs: ENROL_FULL, scene });
    await t.speak(1_800);
    expect(t.r.snapshot().speaker?.lock).toBe('locked');
    expect(t.told).toHaveLength(1); // the page did interrupt (speech wins: a sentence with a stop word)
    expect(t.ferret.state.interrupts).toBe(1);
    expect(t.ferret.state.active).toBe(true); // the replacement work was not ended by the machine's send
  });
});

describe('probe 2: a 1.8 s enrolment turn, then an interim "Stop." while the lock is still LEARNING', () => {
  // Silent work only: windows under a playing reply are never learned from, so the enrolment cannot complete there.
  test('the page interrupts, the enrolment completes, the machine does not interrupt again', async () => {
    const t = await oneTurn({ said: () => 'Stop.', enrolMs: ENROL_SHORT });
    await t.speak(1_200);
    expect(t.r.snapshot().speaker?.lock).toBe('locked'); // the enrolment completed inside the utterance
    expect(t.told).toHaveLength(1);
    expect(t.ferret.state.interrupts).toBe(1);
    expect(t.ferret.state.active).toBe(true);
  });
});

describe('the machine first: a vouched bare "Stop." is its one interrupt, and the page then leaves the turn alone', () => {
  test.each(SCENES)('%s', async scene => {
    const t = await oneTurn({ said: () => 'Stop.', enrolMs: ENROL_FULL, scene, late: true });
    await t.speak(1_000);
    const turn = t.r.snapshot().turn;
    expect(t.ferret.state.interrupts).toBe(1);
    expect(t.ferret.state.active).toBe(false);
    expect(t.r.snapshot().speaker?.stoppedNow).toBe(turn); // the snapshot says the work stop went as a send-now
    // A bare stop word is never the page's work stop while locked; the sentence case (page reads `stoppedNow` first) is `work-gate.test.ts`.
    t.driver.pump();
    expect(t.told).toEqual([]);
  });
});

describe('review round 5: the page tells the machine it interrupted only AFTER its request was answered as done', () => {
  // Locked, an interim sentence then the final bare "Stop.", a healthy voice stream, and the page's interrupt request did nothing: the
  // page's `interrupted` frame used to go FIRST, so the machine sent the vouched Stop plain and the owner's stop was lost.
  test.each(['fails', 'absent'] as const)(
    'the interrupt request %s: no frame, and the vouched "Stop." interrupts the work ONCE',
    async request => {
      const t = await oneTurn({
        said: call => (call === 0 ? 'Stop, wait there.' : 'Stop.'),
        enrolMs: ENROL_FULL,
        request,
      });
      await t.speak(1_800);
      expect(t.r.snapshot().speaker?.lock).toBe('locked');
      expect(t.told).toHaveLength(1); // the page did try (speech wins)
      expect(t.ferret.state.interrupts).toBe(1); // the machine's send-now stopped the work
      expect(t.ferret.state.active).toBe(false);
      expect(t.r.snapshot().speaker?.stoppedNow).toBe(t.r.snapshot().turn);
    },
  );

  test('the request succeeds: the frame follows it, and the turn is interrupted ONCE in total (the round-4 outcome)', async () => {
    const t = await oneTurn({
      said: call => (call === 0 ? 'Stop, wait there.' : 'Stop.'),
      enrolMs: ENROL_FULL,
      request: 'ok',
    });
    await t.speak(1_800);
    expect(t.told).toHaveLength(1);
    expect(t.ferret.state.interrupts).toBe(1);
    expect(t.ferret.state.active).toBe(true); // the replacement work survives
  });
});

describe('review round 5: a stray `interrupted` frame for a turn that is not the current one changes nothing', () => {
  test('a frame naming the NEXT turn, sent before it opens, does not make its vouched "Stop." a plain send', async () => {
    const t = await oneTurn({ said: () => 'Stop.', enrolMs: ENROL_FULL, request: 'absent' });
    const next = t.r.snapshot().turn + 1;
    t.r.stream.fromClient(encodeInterruptedFrame({ t: 'interrupted', turn: next }));
    t.r.stream.fromClient(encodeInterruptedFrame({ t: 'interrupted', turn: next + 5 }));
    await t.speak(1_000);
    expect(t.r.snapshot().turn).toBe(next);
    expect(t.ferret.state.interrupts).toBe(1);
    expect(t.ferret.state.active).toBe(false);
  });
});
