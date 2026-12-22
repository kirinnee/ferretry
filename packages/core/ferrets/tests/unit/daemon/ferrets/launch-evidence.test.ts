import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { FerretRecord } from '../../../../contract/ids.ts';
import { LAUNCHES_KEPT, loginTimeline, withLaunch } from '../../../../daemon/lib/ferrets/launch-evidence.ts';

const base = { id: 'f1', login: 'login-a' } as unknown as FerretRecord;
const at = (n: number) => new Date(Date.UTC(2026, 11, 20, 10, 0, 0) + n * 1_000).toISOString() as Instant;
const launch = (n: number, fresh: boolean, login = 'login-a') => ({ at: at(n), login, fresh });

describe('the launch evidence a record carries', () => {
  test('a first fresh launch names one conversation and is on its login all along', () => {
    const record = withLaunch(base, launch(0, true));

    expect(record.earlierConversation).toBeUndefined();
    expect(loginTimeline(record)).toEqual({ first: 'login-a', changes: [], transcripts: 1, launches: 1 });
  });

  test('a record that never recorded a launch is on its current login, one conversation', () => {
    expect(loginTimeline(base)).toEqual({ first: 'login-a', changes: [], transcripts: 1, launches: 0 });
  });

  test('a launch that says nothing (same login, same conversation) is not kept, but still advances the launch count', () => {
    let record = withLaunch(base, launch(0, true));
    for (let n = 1; n < 50; n += 1) record = withLaunch(record, launch(n, false));

    expect(record.launches).toHaveLength(1);
    expect(record.launchCount).toBe(50);
    expect(loginTimeline(record).launches).toBe(50);
  });

  test('a record that never recorded a launch has launched zero times', () => {
    expect(loginTimeline(base).launches).toBe(0);
  });

  test('a change of login is kept, and is the only change the timeline names', () => {
    let record = withLaunch(base, launch(0, true));
    record = withLaunch(record, launch(1, false, 'login-b'));
    record = withLaunch(record, launch(2, false, 'login-b'));

    expect(loginTimeline(record)).toEqual({
      first: 'login-a',
      changes: [{ at: at(1), login: 'login-b' }],
      transcripts: 1,
      launches: 3,
    });
  });

  test('a fresh launch after another names a second conversation, and the flag is sticky', () => {
    const record = withLaunch(withLaunch(base, launch(0, true)), launch(1, true));

    expect(record.earlierConversation).toBe(true);
    expect(loginTimeline(record).transcripts).toBe(2);
  });

  test('a FIRST launch that only continues a conversation names an earlier one (inferred), and is not a known start', () => {
    const record = withLaunch(base, launch(0, false));

    expect(record.earlierConversation).toBe(true);
    expect(loginTimeline(record)).toEqual({
      first: undefined,
      changes: [{ at: at(0), login: 'login-a' }],
      transcripts: 2,
      launches: 1,
    });
  });

  test('eviction at the cap never clears the flag: A, B fresh, then enough login changes to push both out', () => {
    let record = withLaunch(withLaunch(base, launch(0, true)), launch(1, true));
    for (let n = 2; n < LAUNCHES_KEPT + 5; n += 1)
      record = withLaunch(record, launch(n, false, n % 2 === 0 ? 'login-b' : 'login-a'));

    expect(record.launches).toHaveLength(LAUNCHES_KEPT);
    expect(record.launches?.[0]?.fresh).toBe(false);
    expect(loginTimeline(record).transcripts).toBe(2);
  });

  test('eviction at the cap keeps the inferred first conversation of a ferret that started by continuing one', () => {
    // Started by continuing A (the first launch is not fresh), spent in A, then restarted fresh into B, then B switched logins until both fell off.
    let record = withLaunch(base, launch(0, false));
    record = withLaunch(record, launch(1, true));
    for (let n = 2; n < LAUNCHES_KEPT + 5; n += 1)
      record = withLaunch(record, launch(n, false, n % 2 === 0 ? 'login-b' : 'login-a'));

    expect(record.launches?.some(entry => entry.fresh)).toBe(false);
    expect(loginTimeline(record).transcripts).toBe(2);
  });

  test('eviction of ordinary same-conversation changes does not invent a second conversation', () => {
    let record = withLaunch(base, launch(0, true));
    for (let n = 1; n < LAUNCHES_KEPT + 50; n += 1)
      record = withLaunch(record, launch(n, false, n % 2 === 0 ? 'login-b' : 'login-a'));

    expect(record.launches).toHaveLength(LAUNCHES_KEPT);
    expect(loginTimeline(record).transcripts).toBe(1);
  });
});
