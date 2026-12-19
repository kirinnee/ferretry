import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import {
  type AgendaAction,
  END_REASONS,
  PUSH_CAP_MS,
  PromoteSchema,
  REQUEST_RAISERS,
  RequestInputSchema,
  type StoredRequest,
  expiryAnswer,
  matchProblem,
  pushVerdict,
  raiserProblem,
  readOfRequest,
  requestProblem,
  signInProblemKey,
} from '../../contract/v2/index.ts';

const NOW = '2026-12-18T12:00:00.000Z';
const LATER = '2026-12-18T12:30:00.000Z';
const choice: AgendaAction = {
  type: 'choice',
  options: [
    { id: 'allow', label: 'Allow' },
    { id: 'deny', label: 'Deny' },
  ],
  recommended: 'deny',
  why: 'Safer.',
};
const fields = (over: object = {}) =>
  RequestInputSchema.parse({ expiresAt: LATER, default: 'deny', problemKey: 'k', ...over });

describe('the request fields', () => {
  test('need an expiry, a default and a problem key; the place is the Inbox unless said, the cause is "other"', () => {
    expect(fields()).toMatchObject({ place: 'inbox', cause: 'other' });
    expect(RequestInputSchema.safeParse({ default: 'deny', problemKey: 'k' }).success).toBe(false);
    expect(RequestInputSchema.safeParse({ expiresAt: LATER, problemKey: 'k' }).success).toBe(false);
    expect(RequestInputSchema.safeParse({ expiresAt: LATER, default: 'deny' }).success).toBe(false);
  });

  test('never take a yes as a default', () => {
    for (const yes of ['allow', 'yes', 'approve', 'accept', 'use-option:', 'use-option:Allow', ''])
      expect(RequestInputSchema.safeParse({ expiresAt: LATER, default: yes, problemKey: 'k' }).success).toBe(false);
    for (const ok of ['deny', 'park', 'wait-for-reset', 'fail', 'use-option:deny'])
      expect(RequestInputSchema.safeParse({ expiresAt: LATER, default: ok, problemKey: 'k' }).success).toBe(true);
  });

  test('a sign-in is keyed by place and account', () => {
    expect(signInProblemKey('github.com', 'ana')).toBe('signin:github.com:ana');
    expect(signInProblemKey('github.com', 'ana')).not.toBe(signInProblemKey('github.com', 'bo'));
    expect(
      PromoteSchema.safeParse({
        request: { expiresAt: LATER, default: 'park', problemKey: signInProblemKey('a', 'b') },
      }).success,
    ).toBe(true);
    expect(
      PromoteSchema.safeParse({ request: { place: 'request', expiresAt: LATER, default: 'park', problemKey: 'k' } })
        .success,
    ).toBe(false);
    expect(END_REASONS).toContain('reset');
  });
});

describe('who may raise', () => {
  test('only a fixed daemon part sets the place to request; any ferret or the owner may use the Inbox and the Log', () => {
    for (const part of REQUEST_RAISERS) expect(raiserProblem('request', { raisedBy: 'daemon' }, part)).toBeUndefined();
    expect(raiserProblem('request', { raisedBy: 'daemon' }, 'stranger')).toContain('fixed daemon part');
    expect(raiserProblem('request', { raisedBy: 'agent' }, 'asks')).toContain('a ferret cannot raise');
    expect(raiserProblem('request', { raisedBy: 'human' }, 'asks')).toContain('fixed daemon part');
    expect(raiserProblem('inbox', { raisedBy: 'agent' }, 'asks')).toBeUndefined();
    expect(raiserProblem('log', { raisedBy: 'human' }, 'asks')).toBeUndefined();
  });
});

describe('what the fields must fit', () => {
  test('an expiry in the future, an option that exists, a match on an option, and no match on a default', () => {
    expect(requestProblem(fields(), choice, NOW)).toBeUndefined();
    expect(requestProblem(fields(), { type: 'got-it' }, NOW)).toBeUndefined();
    expect(requestProblem(fields({ expiresAt: NOW }), choice, NOW)).toContain('future');
    expect(requestProblem(fields({ default: 'use-option:deny' }), choice, NOW)).toBeUndefined();
    expect(requestProblem(fields({ default: 'use-option:maybe' }), choice, NOW)).toContain('not an option');
    expect(requestProblem(fields({ default: 'use-option:deny' }), { type: 'got-it' }, NOW)).toContain('none');
    expect(requestProblem(fields({ match: { yes: 'allow', text: 'main' } }), choice, NOW)).toBeUndefined();
    expect(requestProblem(fields({ match: { yes: 'other', text: 'main' } }), choice, NOW)).toContain('does not offer');
    expect(
      requestProblem(fields({ default: 'use-option:deny', match: { yes: 'allow', text: 'main' } }), choice, NOW),
    ).toContain('needs a match');
  });
});

const stored = (over: object = {}): StoredRequest => ({ ...fields(over), waiting: ['f-1'] });

describe('the match', () => {
  test('is asked of the guarded yes only, and typed in full', () => {
    const guarded = stored({ match: { yes: 'allow', text: 'feature/x' } });
    expect(matchProblem(guarded, 'allow', 'feature/x')).toBeUndefined();
    expect(matchProblem(guarded, 'allow', undefined)).toContain('feature/x');
    expect(matchProblem(guarded, 'allow', 'Feature/x')).toContain('exactly');
    expect(matchProblem(guarded, 'deny', undefined)).toBeUndefined();
    expect(matchProblem(guarded, undefined, undefined)).toBeUndefined();
    expect(matchProblem(stored(), 'allow', undefined)).toBeUndefined();
    expect(matchProblem(undefined, 'allow', undefined)).toBeUndefined();
  });
});

describe('what expiry says, and the push cap', () => {
  test('a default is never turned into an approval', () => {
    expect(expiryAnswer('deny')).toEqual({ effect: 'reject', text: 'expired: deny was used' });
    expect(expiryAnswer('fail').effect).toBe('reject');
    expect(expiryAnswer('park').effect).toBe('needs-info');
    expect(expiryAnswer('wait-for-reset').effect).toBe('needs-info');
    expect(expiryAnswer('use-option:deny')).toEqual({
      effect: 'choose',
      choice: 'deny',
      text: 'expired: use-option:deny was used',
    });
  });

  test('one urgent push per cause per ten minutes; the loud causes skip it', () => {
    const at = (offset: number) => new Date(Date.parse(NOW) + offset).toISOString();
    expect(PUSH_CAP_MS).toBe(600_000);
    expect(pushVerdict('other', undefined, NOW)).toEqual({ push: true });
    expect(pushVerdict('other', NOW, at(5 * 60_000))).toEqual({ push: false, again: at(PUSH_CAP_MS) });
    expect(pushVerdict('other', NOW, at(PUSH_CAP_MS))).toEqual({ push: true });
    for (const cause of ['code', 'daemon-down', 'disk-full', 'unknown-device'] as const)
      expect(pushVerdict(cause, NOW, at(1))).toEqual({ push: true });
  });
});

describe('the read shape', () => {
  test('restates the expiry as the push life, and carries every optional field when it has one', () => {
    const bare = readOfRequest(stored());
    expect(bare).toMatchObject({ pushUntil: LATER, expiresAt: LATER, waiting: ['f-1'], place: 'inbox' });
    for (const key of ['login', 'match', 'unlocks', 'undo', 'promotedBy', 'expired']) expect(key in bare).toBe(false);
    const full = readOfRequest({
      ...stored({ login: 'github', match: { yes: 'allow', text: 'm' }, unlocks: 'two ferrets', undo: 'revoke it' }),
      promotedBy: 'f-lead',
      expired: { at: LATER as Instant, default: 'deny' },
    });
    expect(full).toMatchObject({
      login: 'github',
      match: { yes: 'allow', text: 'm' },
      unlocks: 'two ferrets',
      undo: 'revoke it',
      promotedBy: 'f-lead',
      expired: { at: LATER, default: 'deny' },
    });
  });
});
