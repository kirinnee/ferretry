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
  FERRET_EXPIRY_MS,
  type RequestFields,
  expiryOf,
  LEAD_CANNOT_ANSWER,
  LEAD_CANNOT_CLOSE,
  daemonMayJoin,
  SHARED_KEY_PROMOTION,
  expiryAnswer,
  ferretExpiry,
  NEVER_EXPIRES,
  NO_EXPIRY_KINDS,
  neverProblem,
  isYes,
  matchProblem,
  ownerOnly,
  roundProblem,
  sharedProblemKey,
  yesOf,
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
  RequestInputSchema.parse({
    expiresAt: LATER,
    default: 'deny',
    problemKey: 'k',
    yes: ['allow'],
    ...over,
  }) as RequestFields;

describe('the request fields', () => {
  test('need an expiry, a default and a problem key; the place is the Inbox unless said, the cause is "other"', () => {
    expect(fields()).toMatchObject({ place: 'inbox', cause: 'other' });
    // An omitted expiry reads (a fixed part may leave it out for a Request that never expires); `expiryOf` decides whether it may.
    expect(RequestInputSchema.safeParse({ default: 'deny', problemKey: 'k' }).success).toBe(true);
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
    // Named, never by a pattern: git accounts and tools may, a plugin that merely starts with the same letters may not.
    for (const named of ['git-accounts', 'tools', 'access']) expect(REQUEST_RAISERS.has(named)).toBe(true);
    for (const other of ['git-accounts2', 'tools-x', 'access2', 'plugin-host', 'mcp', 'loops'])
      expect(raiserProblem('request', { raisedBy: 'daemon' }, other)).toContain('fixed daemon part');
    expect(raiserProblem('request', { raisedBy: 'agent' }, 'asks')).toContain('a ferret cannot raise');
    expect(raiserProblem('request', { raisedBy: 'human' }, 'asks')).toContain('fixed daemon part');
    expect(raiserProblem('inbox', { raisedBy: 'agent' }, 'asks')).toBeUndefined();
    expect(raiserProblem('log', { raisedBy: 'human' }, 'asks')).toBeUndefined();
  });
});

describe('what the fields must fit', () => {
  test('an expiry in the future, an option that exists, a match on an option, and no match on a default', () => {
    expect(requestProblem(fields(), choice, NOW)).toBeUndefined();
    expect(requestProblem(fields({ yes: undefined }), { type: 'got-it' }, NOW)).toBeUndefined();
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

  test('a choice names its yes options; a default is never one, whatever else is set', () => {
    expect(requestProblem(fields({ yes: undefined }), choice, NOW)).toContain('names which options are a yes');
    expect(requestProblem(fields({ yes: undefined, match: { yes: 'allow', text: 'm' } }), choice, NOW)).toBeUndefined();
    expect(requestProblem(fields({ yes: ['maybe'] }), choice, NOW)).toContain('yes option maybe');
    expect(requestProblem(fields({ yes: ['deny'], match: { yes: 'allow', text: 'm' } }), choice, NOW)).toContain(
      'not in yes',
    );
    expect(requestProblem(fields({ yes: ['allow'] }), { type: 'got-it' }, NOW)).toContain('is not one');
    expect(requestProblem(fields({ default: 'use-option:allow' }), choice, NOW)).toContain('never says yes');
    expect(requestProblem(fields({ default: 'use-option:allow', yes: ['allow', 'deny'] }), choice, NOW)).toContain(
      'never says yes',
    );
    expect(roundProblem(fields({ default: 'use-option:allow' }), choice)).toContain('never says yes');
    // a round written later that drops an option the Request names is refused
    const only: AgendaAction = {
      type: 'choice',
      options: [{ id: 'deny', label: 'Deny' }],
      recommended: 'deny',
      why: 'W.',
    };
    expect(roundProblem(fields(), only)).toContain('yes option allow');
    expect(roundProblem(fields({ default: 'use-option:deny', yes: ['deny'] }), only)).toContain('never says yes');
  });

  test('the yes options are the named ones, else the one a match guards; only a chosen yes option is a yes', () => {
    expect(yesOf(fields())).toEqual(['allow']);
    expect(yesOf(fields({ yes: undefined, match: { yes: 'deny', text: 'm' } }))).toEqual(['deny']);
    expect(yesOf(fields({ yes: undefined }))).toEqual([]);
    const request = fields();
    expect(isYes(request, { effect: 'choose', choice: 'allow' })).toBe(true);
    for (const answer of [
      { effect: 'choose', choice: 'deny' },
      { effect: 'choose' },
      { effect: 'done' },
      { effect: 'reject', choice: 'allow' },
      { effect: 'approve', choice: 'allow' },
      { effect: 'dismiss' },
      { effect: 'ask-again' },
      undefined,
    ])
      expect(isYes(request, answer)).toBe(false);
  });

  test('only the owner answers a Request in the Requests or one whose default already ran; a join key is shared by design for sign-ins', () => {
    expect(ownerOnly({ place: 'request' }, null)).toBe(true);
    expect(ownerOnly({ place: 'inbox' }, '2026-12-18T12:00:00.000Z')).toBe(true);
    expect(ownerOnly({ place: 'inbox' }, null)).toBe(false);
    expect(LEAD_CANNOT_ANSWER).toContain('A lead cannot answer a Request');
    expect(sharedProblemKey('signin:github.com:ana')).toBe(true);
    expect(sharedProblemKey('disk:/')).toBe(false);
    expect(LEAD_CANNOT_CLOSE).toContain('A lead cannot close a Request');
  });

  test('a daemon part joins ONLY what a part raised: a ferret’s row, promoted by its lead or not, never shares a yes with it', () => {
    expect(daemonMayJoin(null)).toBe(true);
    expect(daemonMayJoin('f-1')).toBe(false);
    expect(SHARED_KEY_PROMOTION).toContain('sign-in');
  });

  test('a ferret’s expiry is kept at a day: a shorter one as it is, a longer one at the bound', () => {
    const now = '2026-12-18T12:00:00.000Z';
    const bound = new Date(Date.parse(now) + FERRET_EXPIRY_MS).toISOString();
    expect(bound).toBe('2026-12-19T12:00:00.000Z');
    const at = (iso: string) => iso as Instant;
    expect(String(ferretExpiry(at('2026-12-18T13:00:00.000Z'), now))).toBe('2026-12-18T13:00:00.000Z');
    expect(String(ferretExpiry(at(bound), now))).toBe(bound);
    expect(String(ferretExpiry(at('2027-12-18T12:00:00.000Z'), now))).toBe(bound);
  });

  test('a stored Request reads back when it ended', () => {
    const ended = { at: '2026-12-18T12:00:00.000Z' as Instant, reason: 'reset' };
    expect(readOfRequest({ ...stored(), ended }).ended).toEqual(ended);
    expect('ended' in readOfRequest(stored())).toBe(false);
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

describe('a Request that never expires', () => {
  const base = { place: 'request', default: 'wait-for-reset', expiresAt: NEVER_EXPIRES, cause: 'disk-full' } as never;
  test('the word sorts after every instant, so the stores need no special case', () => {
    expect(NEVER_EXPIRES > '2999-12-31T23:59:59.999Z').toBe(true);
    expect(RequestInputSchema.safeParse({ ...(base as object), problemKey: 'k' }).success).toBe(true);
    expect(RequestInputSchema.safeParse({ ...(base as object), problemKey: 'k', expiresAt: 'sometime' }).success).toBe(
      false,
    );
  });
  test('is allowed only in the Requests, with the default wait-for-reset, on every write', () => {
    expect(neverProblem(base)).toBeUndefined();
    expect(neverProblem({ ...(base as object), place: 'inbox' } as never)).toContain('place: request');
    expect(neverProblem({ ...(base as object), default: 'deny' } as never)).toContain('wait-for-reset');
    expect(
      neverProblem({ place: 'inbox', default: 'deny', expiresAt: '2030-01-01T00:00:00.000Z' } as never),
    ).toBeUndefined();
  });
  test('a fixed part may leave the expiry out (it is stored as never); nobody else, and no other Request, may', () => {
    const quiet = { place: 'request', default: 'wait-for-reset', cause: 'disk-full' } as const;
    expect(expiryOf(quiet, 'part')).toEqual({ expiresAt: NEVER_EXPIRES });
    expect(expiryOf({ ...quiet, expiresAt: NEVER_EXPIRES }, 'part')).toEqual({ expiresAt: NEVER_EXPIRES });
    expect(expiryOf({ ...quiet, expiresAt: LATER }, 'part')).toEqual({ expiresAt: LATER as Instant });
    expect(expiryOf({ ...quiet, default: 'deny' }, 'part')).toMatchObject({
      problem: expect.stringContaining('expiresAt'),
    });
    expect(expiryOf({ ...quiet, place: 'inbox' }, 'part')).toMatchObject({
      problem: expect.stringContaining('place: request'),
    });
    expect(expiryOf({ ...quiet, expiresAt: NEVER_EXPIRES, default: 'deny' }, 'part')).toMatchObject({
      problem: expect.stringContaining('wait-for-reset'),
    });
    expect(expiryOf({ default: 'deny' }, 'part')).toMatchObject({ problem: expect.stringContaining('expiresAt') });
    for (const expiresAt of [undefined, NEVER_EXPIRES])
      expect(expiryOf({ ...quiet, expiresAt }, 'ferret')).toMatchObject({ problem: expect.stringContaining('ferret') });
    expect(expiryOf({ ...quiet, expiresAt: LATER }, 'ferret')).toEqual({ expiresAt: LATER as Instant });
  });
  test('only the kinds the spec gives no expiry may: three causes and five kinds; a code or any other Request names an instant', () => {
    const open = { place: 'request', default: 'wait-for-reset' } as const;
    for (const cause of ['daemon-down', 'disk-full', 'unknown-device'] as const) {
      expect(expiryOf({ ...open, cause }, 'part')).toEqual({ expiresAt: NEVER_EXPIRES });
      expect(expiryOf({ ...open, cause, expiresAt: NEVER_EXPIRES }, 'part')).toEqual({ expiresAt: NEVER_EXPIRES });
    }
    for (const kind of NO_EXPIRY_KINDS) {
      expect(expiryOf({ ...open, cause: 'other', kind }, 'part')).toEqual({ expiresAt: NEVER_EXPIRES });
      expect(expiryOf({ ...open, kind }, 'part')).toEqual({ expiresAt: NEVER_EXPIRES });
    }
    for (const cause of ['code', 'other'] as const)
      for (const expiresAt of [undefined, NEVER_EXPIRES])
        expect(expiryOf({ ...open, cause, expiresAt }, 'part')).toMatchObject({
          problem: expect.stringContaining(`a ${cause} Request names when it ends`),
        });
    expect(expiryOf({ ...open }, 'part')).toMatchObject({ problem: expect.stringContaining('names when it ends') });
    // an instant is always fine, whatever the kind
    expect(expiryOf({ ...open, cause: 'code', expiresAt: LATER }, 'part')).toEqual({ expiresAt: LATER as Instant });
    expect(RequestInputSchema.safeParse({ ...open, problemKey: 'k', kind: 'warden-retry' }).success).toBe(true);
    expect(RequestInputSchema.safeParse({ ...open, problemKey: 'k', kind: 'anything' }).success).toBe(false);
  });
  test('a ferret raise or lead promotion is kept at a day, never forever', () => {
    expect(String(ferretExpiry(NEVER_EXPIRES, '2026-12-18T12:00:00.000Z'))).toBe('2026-12-19T12:00:00.000Z');
  });
});
