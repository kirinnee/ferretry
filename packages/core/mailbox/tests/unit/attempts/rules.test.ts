import { describe, expect, test } from 'bun:test';
import type { AttemptPhase } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs } from '@ferretry/std';
import {
  canMove,
  isClaimed,
  isFinished,
  isOpen,
  lastAttempt,
  moveAttempt,
  newEntry,
  nextChannel,
  startAttempt,
  stateOf,
  type SendEntry,
} from '../../../daemon/lib/attempts/rules.ts';

const at = instantFromEpochMs(1_000);
const later = instantFromEpochMs(2_000);
const entry = newEntry('s1', 'hello', ['mcp-channel', 'typed']);
const started = (e: SendEntry = entry): SendEntry => {
  const result = startAttempt(e, at);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
const moved = (e: SendEntry, n: number, to: AttemptPhase, key?: string): SendEntry => {
  const result = moveAttempt(e, n, to, later, key === undefined ? {} : { key });
  if (!result.ok) throw new Error(result.error);
  return result.value;
};

describe('the state diagram', () => {
  test('has exactly the arrows of the design and no others', () => {
    // Arrange
    const phases: AttemptPhase[] = ['prepared', 'handed', 'acked', 'refused', 'unknown', 'proven', 'unconfirmed'];
    const arrows = [
      'prepared>handed',
      'handed>acked',
      'handed>refused',
      'handed>unknown',
      'acked>proven',
      'acked>unconfirmed',
      'unknown>acked',
      'unknown>refused',
      'unknown>unconfirmed',
      'unconfirmed>proven',
    ];
    // Act
    const found = phases.flatMap(from => phases.filter(to => canMove(from, to)).map(to => `${from}>${to}`));
    // Assert
    expect(found.sort()).toEqual(arrows.sort());
  });

  test('open and claimed phases tell apart an attempt with no result from one the harness may hold', () => {
    expect((['prepared', 'handed', 'unknown'] as const).every(isOpen)).toBe(true);
    expect((['acked', 'proven', 'unconfirmed'] as const).every(isClaimed)).toBe(true);
    expect(isOpen('acked')).toBe(false);
    expect(isClaimed('refused')).toBe(false);
  });
});

describe('S-1 at most one open attempt, and S-5 a claimed send never goes again', () => {
  test('a second attempt cannot start while one is open', () => {
    expect(startAttempt(started(), at).ok).toBe(false);
  });
  test('nor after an ack, a proof or an unconfirmed end', () => {
    const acked = moved(moved(started(), 1, 'handed'), 1, 'acked');
    expect(startAttempt(acked, at).ok).toBe(false);
    expect(nextChannel(acked)).toBeUndefined();
    expect(nextChannel(moved(acked, 1, 'unconfirmed'))).toBeUndefined();
  });
  test('only the newest attempt may move', () => {
    const second = started(moved(moved(started(), 1, 'handed'), 1, 'refused'));
    const result = moveAttempt(second, 1, 'acked', later);
    expect(result).toEqual({ ok: false, error: 'attempt 1 is not the newest attempt' });
    expect(moveAttempt(entry, 1, 'handed', later).ok).toBe(false);
  });
  test('a move the diagram has no arrow for is refused', () => {
    const result = moveAttempt(started(), 1, 'acked', later);
    expect(result).toEqual({ ok: false, error: 'an attempt cannot go from prepared to acked' });
  });
});

describe('S-4 a refused attempt hands the send to the next channel', () => {
  test('the next attempt uses the next channel in the order, until none is left', () => {
    const first = moved(moved(started(), 1, 'handed'), 1, 'refused');
    expect(nextChannel(first)).toBe('typed');
    const second = moved(moved(started(first), 2, 'handed'), 2, 'refused');
    expect(nextChannel(second)).toBeUndefined();
    expect(startAttempt(second, at)).toEqual({ ok: false, error: expect.stringContaining('no attempt may start') });
    expect(second.attempts.map(a => a.channel)).toEqual(['mcp-channel', 'typed']);
  });
});

describe('where a send stands', () => {
  test('held, in flight, awaiting proof, proven, unconfirmed and refused', () => {
    const prepared = started();
    const handed = moved(prepared, 1, 'handed');
    const acked = moved(handed, 1, 'acked', 'k1');
    expect(stateOf(entry)).toBe('in-flight');
    expect(stateOf(prepared)).toBe('held');
    expect(stateOf(handed)).toBe('in-flight');
    expect(stateOf(moved(handed, 1, 'unknown'))).toBe('in-flight');
    expect(stateOf(acked)).toBe('awaiting-proof');
    expect(stateOf(moved(acked, 1, 'proven'))).toBe('proven');
    expect(stateOf(moved(acked, 1, 'unconfirmed'))).toBe('unconfirmed');
    const refusedOnce = moved(handed, 1, 'refused');
    expect(stateOf(refusedOnce)).toBe('in-flight');
    expect(stateOf(moved(moved(started(refusedOnce), 2, 'handed'), 2, 'refused'))).toBe('refused');
  });
  test('a finished send keeps no words; an unfinished one keeps them', () => {
    const acked = moved(moved(started(), 1, 'handed'), 1, 'acked', 'k1');
    expect(acked.text).toBe('hello');
    expect(isFinished(acked)).toBe(false);
    const proven = moved(acked, 1, 'proven');
    expect(isFinished(proven)).toBe(true);
    expect(proven).not.toHaveProperty('text');
  });
  test('a move records the time, the key and the reason it was given', () => {
    const result = moveAttempt(moved(started(), 1, 'handed'), 1, 'unknown', later, { key: 'k', reason: 'why' });
    expect(result.ok && lastAttempt(result.value)).toEqual({
      n: 1,
      channel: 'mcp-channel',
      phase: 'unknown',
      at: later,
      key: 'k',
      reason: 'why',
    });
  });
});
