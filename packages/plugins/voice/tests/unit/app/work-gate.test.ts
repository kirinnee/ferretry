import { describe, expect, test } from 'bun:test';
import { createBargeWiring } from '../../../app/lib/voice-mode/barge-wiring.ts';
import { createWorkGate } from '../../../app/lib/voice-mode/work-gate.ts';

/**
 * ONE SPOKEN TURN, AT MOST ONE WORK INTERRUPT, the page's half: the machine's snapshot says it already sent turn N's work stop as a
 * send-now (`speaker.stoppedNow`), so the page leaves turn N (and any earlier turn) alone; a later turn is the page's as ever, and the
 * page's interrupt names the turn it was for.
 */

describe('the work gate', () => {
  test('the interrupt names its turn, and nothing is stopped yet when the machine has said nothing', () => {
    const told: number[] = [];
    const gate = createWorkGate(turn => told.push(turn));
    gate.interrupt(3);
    expect(told).toEqual([3]);
  });

  test('a turn the machine already stopped as a send-now (and any earlier one) is never interrupted; a later turn is', () => {
    const told: number[] = [];
    const gate = createWorkGate(turn => told.push(turn));
    gate.snapshot({ lock: 'locked', stoppedNow: 5 });
    gate.interrupt(5);
    gate.interrupt(4);
    gate.interrupt(6);
    expect(told).toEqual([6]);
  });

  test('a snapshot without the key never lifts the mark (the key rides only while its turn is the newest)', () => {
    const told: number[] = [];
    const gate = createWorkGate(turn => told.push(turn));
    gate.snapshot({ lock: 'locked', stoppedNow: 5 });
    gate.snapshot({ lock: 'locked' });
    gate.snapshot(undefined);
    gate.interrupt(5);
    expect(told).toEqual([]);
  });

  test('no turn at all is never an interrupt', () => {
    const told: number[] = [];
    createWorkGate(turn => told.push(turn)).interrupt(undefined);
    expect(told).toEqual([]);
  });
});

describe('through the real barge wiring, working', () => {
  const room = new Int16Array(640);
  const open = (effects: string[]) => {
    const wiring = createBargeWiring({
      pause: () => undefined,
      resume: () => undefined,
      stop: () => effects.push('stop'),
      retire: () => undefined,
      interruptWork: turn => effects.push(`interruptWork:${turn}`),
    });
    for (let at = 0; at < 20; at += 1) wiring.unit(room, false, true);
    return wiring;
  };

  test('lock off: a stop sentence interrupts the work for ITS turn', () => {
    const effects: string[] = [];
    const wiring = open(effects);
    wiring.snapshot({ state: 'hearing', turn: 3 });
    wiring.words({ turn: 3, text: 'Stop, wait there.' });
    expect(effects).toContain('interruptWork:3');
  });

  test('the machine already stopped turn 3 as a send-now: the sentence cuts the audio, the work is left alone', () => {
    const effects: string[] = [];
    const wiring = open(effects);
    wiring.snapshot({ state: 'hearing', turn: 3, speaker: { lock: 'locked', verdict: 'me', stoppedNow: 3 } });
    wiring.words({ turn: 3, text: 'Stop, wait there.' });
    expect(effects.filter(each => each.startsWith('interruptWork'))).toEqual([]);
    expect(effects).toContain('stop');
  });

  test('a later turn is the page’s again', () => {
    const effects: string[] = [];
    const wiring = open(effects);
    wiring.snapshot({ state: 'hearing', turn: 3, speaker: { lock: 'locked', verdict: 'me', stoppedNow: 3 } });
    wiring.snapshot({ state: 'hearing', turn: 4, speaker: { lock: 'locked', verdict: 'me' } });
    wiring.words({ turn: 4, text: 'Stop, wait there.' });
    expect(effects).toContain('interruptWork:4');
  });
});
