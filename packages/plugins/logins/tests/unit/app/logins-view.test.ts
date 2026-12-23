import { describe, expect, it } from 'bun:test';
import {
  finishSignInLabel,
  hasSharedEmails,
  loginExplanation,
  loginGroups,
  loginName,
  loginUse,
  loginUsedBy,
  signedInSentence,
  signInCoverage,
  slotBadge,
  terminalBadge,
  usageBars,
  usageBarText,
} from '../../../app/lib/logins-view.ts';
import { login, loginList } from '../cli/fakes.ts';

const NOW = Date.parse('2026-11-01T10:00:00.000Z');

describe('how a login is worded', () => {
  it('names a login by who it is: email, else plan, else where its sign-in comes from; never by its id', () => {
    expect(loginName(login({ label: 'work' }))).toBe('you@example.com (work)');
    expect(loginName(login({ id: 'claude-x', email: undefined, store: 'host' }))).toBe(
      'Claude · signed in on this machine',
    );
    expect(loginName(login({ id: 'claude-x', email: undefined, store: 'ferretry' }))).toBe(
      'Claude · Claude.ai sign-in',
    );
    expect(
      loginName(login({ id: 'codex-x', email: undefined, harness: 'codex', harnesses: ['codex'], store: 'ferretry' })),
    ).toBe('Codex · ChatGPT sign-in');
    expect(loginName(login({ id: 'k', email: undefined, store: 'environment', label: 'qa' }))).toBe(
      'Claude · API key (qa)',
    );
    const withPlan = login({ id: 'p', email: undefined, store: 'host' });
    expect(loginName({ ...withPlan, status: { ...withPlan.status, planType: 'Pro' } })).toBe(
      'Claude · signed in on this machine — Pro',
    );
  });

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

  it('badges a login shared with the terminal or copied as an empty slot, and explains a copied slot', () => {
    expect(terminalBadge(login({ sharedWithTerminal: true }))).toBe('Same sign-in as claude in your terminal');
    expect(terminalBadge(login())).toBeNull();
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
    expect(bars?.map(usageBarText)).toEqual(['5h: 85% used · resets in 2h', 'Week: not measured yet']);
    expect(bars?.[0]?.high).toBe(true);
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
