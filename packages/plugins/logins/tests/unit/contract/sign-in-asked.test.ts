import { describe, expect, it } from 'bun:test';
import { loginNeed, signInAsked } from '../../../contract/index.ts';
import { login } from '../cli/fakes.ts';

const ENDED = {
  word: 'needs_sign_in',
  label: 'Needs sign-in',
  reason: 'refresh_expired',
  explanation: 'The sign-in ended.',
  lastCheckInconclusive: false,
};
const work = login({ id: 'claude-work', label: 'Work', email: 'you@example.com' });
const spare = login({ id: 'claude-spare', label: 'Spare', email: undefined, status: ENDED });
const codex = login({ id: 'codex-one', label: undefined, email: undefined, harness: 'codex', harnesses: ['codex'] });
const glm = login({
  id: 'glm',
  label: undefined,
  email: undefined,
  store: 'environment',
  harnesses: ['claude-code', 'codex'],
  status: ENDED,
});
const all = [work, spare, codex, glm];

const ids = (named: string, logins = all): readonly string[] | string => {
  const asked = signInAsked(named, logins);
  return asked.kind === 'logins' ? asked.logins.map(each => each.id) : asked.kind;
};

describe('which logins `show sign-in` means', () => {
  it('with no name: every login that waits, or that none does', () => {
    expect(ids('')).toEqual(['claude-spare', 'glm']);
    expect(ids('  ', [work, codex])).toBe('none');
    expect(ids('', [])).toBe('none');
  });

  it('one by its id, label or email, in any case, whether it waits or not', () => {
    for (const named of ['claude-work', 'WORK', ' you@example.com ']) expect(ids(named)).toEqual(['claude-work']);
    expect(ids('claude-spare')).toEqual(['claude-spare']);
  });

  it('a tool by any name a person gives it: the ones that wait first, else every one of it', () => {
    for (const named of ['claude', 'Claude Code', 'claude-code']) expect(ids(named)).toEqual(['claude-spare', 'glm']);
    for (const named of ['codex', 'ChatGPT']) expect(ids(named, [work, codex])).toEqual(['codex-one']);
  });

  it('an id wins over a tool of the same name', () => {
    expect(ids('codex', [codex, login({ id: 'codex' })])).toEqual(['codex']);
  });

  it('nothing for a name nobody has, and for a tool without a login that is on', () => {
    expect(ids('gemini')).toBe('unknown');
    expect(ids('codex', [work])).toBe('unknown');
    expect(ids('codex', [login({ ...codex, disabled: { reason: 'off' } })])).toBe('unknown');
  });
});

describe('what a login waits for', () => {
  it('a sign-in, a key, or nothing', () => {
    expect([work, spare, glm].map(loginNeed)).toEqual([undefined, 'sign-in', 'key']);
    expect(loginNeed(login({ status: ENDED, disabled: { reason: 'off' } }))).toBeUndefined();
  });
});
