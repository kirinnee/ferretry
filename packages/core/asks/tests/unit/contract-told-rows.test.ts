/** Which notice only tells: the program's word (raiser and raise key). Everything not in the table waits for a Got it, also a raiser nobody thought of. */
import { describe, expect, test } from 'bun:test';
import { RaiseKeySchema, toldFlag, toldKey } from '../../contract/v2/index.ts';

type Facts = Parameters<typeof toldFlag>[0];
const facts = (raiser: string, raiseKey: string | null, extra: Partial<Facts> = {}): Facts => ({
  type: 'notice',
  state: 'open',
  raisedBy: 'daemon',
  raiser,
  raiseKey,
  ...extra,
});

describe('toldFlag', () => {
  test('a ferret’s notice sent with --no-ack, a word about a rule and three notices of the Warden only tell', () => {
    for (const each of [
      facts('asks', toldKey('f1', 'r1'), { raisedBy: 'agent' }),
      facts('asks', 'rule-notice:f1:ended:r2:2026-12-26'),
      facts('warden', 'warden:outage'),
      facts('warden', 'warden:machine-reading'),
      facts('warden', 'warden:daily-line:2026-12-26'),
    ])
      expect([each.raiseKey, toldFlag(each)]).toEqual([each.raiseKey, { told: true }]);
  });

  test('what stopped, what costs and what he must change waits for him; so does a raiser nobody thought of', () => {
    for (const each of [
      facts('asks', null, { raisedBy: 'agent' }),
      facts('usage', 'budget:work:daily:2026-12-26T08:00:00.000Z:h500'),
      facts('logins', 'logins.limit:work'),
      facts('warden', 'warden:settings-unread'),
      facts('warden', 'warden:sweep-stuck'),
      facts('warden', 'warden:pressure:e1'),
      facts('warden', 'warden:input-stuck'),
      facts('warden', 'warden:auto-move-failed'),
      facts('warden', 'f.f1.warden:ask:idle'),
      facts('warden', 'w-0123456789012345678901234567890123456789'),
      facts('garden', 'garden:hello'),
      // The key of a --no-ack notice says it only on what a ferret sent through Asks' own route.
      facts('garden', toldKey('f1', 'r1'), { raisedBy: 'agent' }),
      facts('asks', toldKey('f1', 'r1')),
      facts('asks', toldKey('f1', 'r1'), { raisedBy: 'human' }),
      facts('asks', 'rule-notice:f1:ended:r2:2026-12-26', { raisedBy: 'agent' }),
    ])
      expect([each.raiseKey, toldFlag(each)]).toEqual([each.raiseKey, {}]);
  });

  test('never a task, a Request or what is over', () => {
    expect(toldFlag(facts('warden', 'warden:outage', { type: 'task' }))).toEqual({});
    expect(toldFlag(facts('asks', toldKey('f1', 'r1'), { type: 'task', raisedBy: 'agent' }))).toEqual({});
    expect(toldFlag(facts('logins', 'logins.login-ended:work'))).toEqual({});
    expect(toldFlag(facts('warden', 'warden:outage', { state: 'dismissed' }))).toEqual({});
  });

  test('the key of a --no-ack notice is one for each request of each ferret, and a raise key', () => {
    expect(toldKey('f1', 'r1')).toBe(toldKey('f1', 'r1'));
    expect(new Set([toldKey('f1', 'r1'), toldKey('f1', 'r2'), toldKey('f2', 'r1')]).size).toBe(3);
    expect(RaiseKeySchema.safeParse(toldKey('f1', 'r'.repeat(128))).success).toBe(true);
  });
});
