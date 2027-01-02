import { describe, expect, it } from 'bun:test';
import {
  finishSignInLabel,
  hasSharedEmails,
  loginExplanation,
  loginGroups,
  loginScreenTitles,
  loginUse,
  loginUsedBy,
  signedInSentence,
  signInCoverage,
  signInTitle,
  slotBadge,
  usageBars,
  usageBarText,
} from '../../../app/lib/logins-view.ts';
import { login, loginList } from '../cli/fakes.ts';

const NOW = Date.parse('2026-11-01T10:00:00.000Z');

describe('what a sign-in panel calls the login', () => {
  const two = loginList(
    login({ id: 'claude-a', email: 'a@example.test' }),
    login({ id: 'claude-b', email: 'b@example.test' }),
    login({ id: 'codex-a', harness: 'codex', harnesses: ['codex'], email: 'c@example.test' }),
  );

  it('says the second of two alike by its number with its email beside it, never as the first', () => {
    expect(signInTitle(two, two.logins[1] as never)).toBe('Claude 2 (b@example.test)');
    expect(signInTitle(two, two.logins[0] as never)).toBe('Claude (a@example.test)');
  });

  it('says only the name when no other login reads alike', () => {
    expect(signInTitle(two, two.logins[2] as never)).toBe('ChatGPT');
  });
});

describe('how a login is worded', () => {
  it('says which runtime was made automatically: none, one made, one by hand, and a mix', () => {
    expect(loginUse(login({ usedBy: [] }))).toBe('Not used yet');
    expect(loginUse(login({ usedBy: ['ds-auto'], usedByDerived: ['ds-auto'] }))).toBe(
      'Used by 1 runtime (made automatically): ds-auto',
    );
    // A hand-made runtime is the person's own: a count, no names.
    expect(loginUse(login({ usedBy: ['ds'] }))).toBe('Used by 1 runtime');
    expect(loginUsedBy(login({ usedBy: ['ds'] })).names).toEqual([]);
    expect(loginUse(login({ usedBy: ['ds', 'ds-auto'], usedByDerived: ['ds-auto'] }))).toBe(
      'Used by 2 runtimes: ds, ds-auto (made automatically)',
    );
    expect(loginUsedBy(login({ usedBy: ['ds', 'ds-auto'], usedByDerived: ['ds-auto'] })).names).toEqual([
      { name: 'ds' },
      { name: 'ds-auto', note: ' (made automatically)' },
    ]);
  });

  it('calls the runtime made from a login what its card is called, and still knows its page', () => {
    const glm = login({ id: 'claude-glm', usedBy: ['hand', 'claude-glm'], usedByDerived: ['claude-glm'] });
    expect(loginUse(glm, 'GLM / Z.ai')).toBe('Used by 2 runtimes: hand, GLM / Z.ai (made automatically)');
    expect(loginUsedBy(glm, 'GLM / Z.ai').names[1]).toEqual({
      name: 'claude-glm',
      shown: 'GLM / Z.ai',
      note: ' (made automatically)',
    });
  });

  it('says who uses a login and what one sign-in covers', () => {
    expect(loginUse(login({ usedBy: [] }))).toBe('Not used yet');
    expect(loginUse(login({ usedBy: ['a', 'b'] }))).toBe('Used by 2 runtimes');
    expect(signInCoverage(login({ usedBy: [] }), 'studio')).toBe('The login is kept on studio. Nothing uses it yet.');
    expect(signInCoverage(login({ usedBy: ['a', 'b'] }), 'studio')).toContain('(2 runtimes)');
    expect(finishSignInLabel(login({ usedBy: ['a', 'b', 'c'] }))).toBe('Finish sign-in for 3 runtimes');
    expect(finishSignInLabel(login({ usedBy: ['a'] }))).toBe('Finish sign-in');
    expect(signedInSentence(0)).toBe('Signed in.');
    expect(signedInSentence(3)).toBe('Signed in. 3 runtimes can launch now.');
  });

  it('badges a login copied as an empty slot, and explains it', () => {
    expect(slotBadge(login({ clonedFrom: 'mac' }))).toBe('Copied slot from mac');
    expect(
      loginExplanation(
        login({
          clonedFrom: 'mac',
          status: {
            word: 'needs_sign_in',
            label: 'Needs sign-in',
            reason: 'not_signed_in',
            explanation: 'x',
            lastCheckInconclusive: false,
          },
        }),
      ),
    ).toContain('Empty slot');
  });

  it('never draws an unmeasured window as zero', () => {
    expect(usageBars(login({ usage: { fiveHour: {}, weekly: {} } }), NOW)).toBeNull();
    const bars = usageBars(
      login({ usage: { fiveHour: { usedPercent: 85, resetsAt: '2026-11-01T12:00:00.000Z' }, weekly: {} } }),
      NOW,
    );
    expect(bars?.map(usageBarText)).toEqual(['5h: 85% used, read time not known · resets in 2h', 'Week: never read']);
    const read = usageBars(
      login({
        usage: {
          fiveHour: { usedPercent: 85, resetsAt: '2026-11-01T12:00:00.000Z' },
          weekly: {},
          at: '2026-11-01T01:00:00.000Z',
        },
      }),
      NOW,
    );
    expect(read?.map(usageBarText)).toEqual([
      '5h: 85% used, read 9 h ago · resets in 2h',
      'Week: read 9 h ago, no number',
    ]);
    expect(bars?.[0]?.high).toBe(true);
  });

  it('keeps the last number of a resting login until its window refills, and says no old number after that', () => {
    const status = {
      word: 'refresh_due' as const,
      label: 'Resting',
      reason: 'access_expired_refreshable' as const,
      explanation: 'x',
      lastCheckInconclusive: false,
    };
    const ago = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();
    const words = (usage: object, over: object = {}) =>
      usageBars(login({ status, usage, ...over }), NOW)?.map(usageBarText);
    const week = { usedPercent: 99, resetsAt: ago(-50) };

    // Read nine hours ago: the five hours refilled four hours ago, the week did not.
    expect(words({ at: ago(9), fiveHour: { usedPercent: 18, resetsAt: ago(4) }, weekly: week })).toEqual([
      expect.stringMatching(/^5h: refilled at .+, not read since$/u),
      'Week: 99% used, read 9 h ago · resets in 2d',
    ]);
    // A reading that named no refill time is believed for as long as the window runs.
    expect(words({ at: ago(4), fiveHour: { usedPercent: 18 }, weekly: week })?.[0]).toBe('5h: 18% used, read 4 h ago');
    expect(words({ at: ago(6), fiveHour: { usedPercent: 18 }, weekly: week })?.[0]).toContain('not read since');
    // Both refilled: the card says so, and is not empty.
    const both = { at: ago(200), fiveHour: { usedPercent: 18 }, weekly: { usedPercent: 99, resetsAt: ago(1) } };
    const refilled = (label: string): string =>
      expect.stringMatching(new RegExp(`^${label}: refilled at .+, not read since$`, 'u')) as unknown as string;
    expect(words(both)).toEqual([refilled('5h'), refilled('Week')]);
    // Nothing was ever read: nothing is said to have refilled.
    expect(words({ fiveHour: {}, weekly: {} })).toBeUndefined();
    // The same for a login that is not resting: one number means one thing.
    expect(words(both, { status: { ...status, word: 'ready' } })?.[1]).toEqual(refilled('Week'));
  });

  it('puts the logins that need a sign-in first, once, and leaves a switched-off one in its own group', () => {
    const status = { ...login().status, word: 'needs_sign_in' as const, label: 'Needs sign-in' };
    const list = loginList(
      login({ id: 'a' }),
      login({ id: 'b', status }),
      login({ id: 'off', status, disabled: { source: 'login' } }),
    );
    expect(loginGroups(list).map(group => [group.title, group.logins.map(entry => String(entry.id))])).toEqual([
      ['Needs sign-in', ['b']],
      ['Claude Code', ['a', 'off']],
    ]);
  });

  it('keeps a login that is a key apart: it needs a key, there is nothing to sign in to', () => {
    const waiting = { ...login().status, word: 'needs_sign_in' as const };
    const list = loginList(
      login({ id: 'glm', store: 'environment', status: waiting }),
      login({ id: 'mine', status: waiting }),
    );
    expect(loginGroups(list).map(group => [group.title, group.logins.map(entry => String(entry.id))])).toEqual([
      ['Needs sign-in', ['mine']],
      ['Needs a key', ['glm']],
    ]);
  });

  it('lists each login once, grouped by the CLI it drives, and explains shared emails', () => {
    const list = loginList(
      login({ id: 'a' }),
      login({ id: 'b', harness: 'codex', harnesses: ['codex'], email: 'x@y.z' }),
      login({ id: 'c', harnesses: ['claude-code', 'codex'], email: 'c@y.z' }),
    );
    expect(loginGroups(list).map(group => [group.title, group.logins.map(entry => String(entry.id))])).toEqual([
      ['Claude Code', ['a']],
      ['Codex', ['b']],
      ['Works with both', ['c']],
    ]);
    expect(hasSharedEmails(list)).toBe(false);
    expect(hasSharedEmails(loginList(login({ id: 'a' }), login({ id: 'b' })))).toBe(true);
  });
});

describe('what a screen of a person calls each login', () => {
  const list = loginList(
    login({ id: 'claude-a', email: 'a@example.test', label: 'work' }),
    login({ id: 'claude-b', email: undefined }),
    login({ id: 'codex-a', harness: 'codex', harnesses: ['codex'], email: 'c@example.test', label: undefined }),
  );

  it("is the email where the daemon sent one, with the person's own word beside it, else the plain name", () => {
    const titles = loginScreenTitles(list);
    expect(titles.get('claude-a')).toBe('a@example.test · work');
    expect(titles.get('claude-b')).toBe('Claude');
    expect(titles.get('codex-a')).toBe('c@example.test');
  });

  it('falls back to the plain name for everyone when the daemon left the email out', () => {
    const left = loginList(...list.logins.map(item => ({ ...item, email: undefined })));
    expect([...loginScreenTitles(left).values()].join(' ')).not.toContain('@');
  });
});
