import { describe, expect, it } from 'bun:test';
import { chipNames, planOfHarness, screenNames, screenTitle } from '../../../contract/login-names.ts';
import type { LoginView } from '../../../contract/wire.ts';

/** Only what a name is made of: the rest of a login is never read. */
const login = (parts: {
  readonly harness?: string;
  readonly store?: LoginView['store'];
  readonly label?: string;
  readonly preset?: string;
  readonly email?: string;
}): LoginView =>
  ({
    harness: parts.harness ?? 'claude-code',
    store: parts.store ?? 'host',
    ...(parts.label === undefined ? {} : { label: parts.label }),
    ...(parts.email === undefined ? {} : { email: parts.email }),
    ...(parts.preset === undefined ? {} : { environment: { preset: { label: parts.preset } } }),
  }) as unknown as LoginView;

describe('chipNames: how a login is named to the owner', () => {
  it('names a sign-in by its tool, and a Codex sign-in by its account (ChatGPT)', () => {
    expect(chipNames([login({}), login({ harness: 'codex' })])).toEqual(['Claude', 'ChatGPT']);
  });

  it('puts the owner’s own label after the name of a sign-in', () => {
    expect(chipNames([login({ label: 'work' }), login({ harness: 'codex', label: 'kirin' })])).toEqual([
      'Claude · work',
      'ChatGPT · kirin',
    ]);
  });

  it('names a key by its provider, and by its own label when it has one, which replaces the provider', () => {
    expect(
      chipNames([
        login({ store: 'environment', preset: 'DeepSeek' }),
        login({ store: 'environment', preset: 'DeepSeek', label: 'work key' }),
        login({ store: 'environment' }),
      ]),
    ).toEqual(['DeepSeek', 'work key', 'API key']);
  });

  it('says a tool it has no words for as it is', () => {
    expect(chipNames([login({ harness: 'dsh' })])).toEqual(['dsh']);
  });

  it('never puts an email in a name', () => {
    const names = chipNames([login({ email: 'kim@example.com' }), login({ label: 'a', email: 'a@b.c' })]);
    expect(names.join(' ')).not.toContain('@');
  });

  it('numbers the second and later logins that would read the same, and leaves a name that is alone', () => {
    expect(chipNames([login({}), login({ harness: 'codex' }), login({}), login({})])).toEqual([
      'Claude',
      'ChatGPT',
      'Claude 2',
      'Claude 3',
    ]);
  });

  it('is empty for no logins', () => {
    expect(chipNames([])).toEqual([]);
  });
});

describe('screenNames: the name a person reads on a screen', () => {
  it('is the email where the login has one, else the plain name', () => {
    expect(screenNames([login({ email: 'kim@example.com' }), login({ harness: 'codex' })])).toEqual([
      { name: 'kim@example.com' },
      { name: 'ChatGPT' },
    ]);
  });

  it('keeps the word the person gave small beside the email, and loses nothing', () => {
    expect(screenNames([login({ email: 'kim@example.com', label: 'laptop' })])).toEqual([
      { name: 'kim@example.com', own: 'laptop' },
    ]);
  });

  it('names a key by its own name, else its provider, never an email', () => {
    expect(
      screenNames([
        login({ store: 'environment', preset: 'DeepSeek' }),
        login({ store: 'environment', preset: 'GLM', label: 'studio key' }),
      ]),
    ).toEqual([{ name: 'DeepSeek' }, { name: 'studio key' }]);
  });

  it('tells two logins of one program with one email apart by a quiet second tag: their label, else their number', () => {
    expect(
      screenNames([
        login({ email: 'kim@example.com', label: 'Studio Co' }),
        login({ email: 'kim@example.com' }),
        login({ email: 'kim@example.com' }),
      ]),
    ).toEqual([
      { name: 'kim@example.com', also: 'Studio Co' },
      { name: 'kim@example.com', also: '2' },
      { name: 'kim@example.com', also: '3' },
    ]);
  });

  it('does not call one email on two different programs a twin', () => {
    expect(
      screenNames([login({ email: 'kim@example.com' }), login({ harness: 'codex', email: 'kim@example.com' })]),
    ).toEqual([{ name: 'kim@example.com' }, { name: 'kim@example.com' }]);
  });

  it('names a program that has no words of its own by its allowance', () => {
    expect(chipNames([login({ harness: 'antigravity' }), login({ harness: 'kiro' })])).toEqual(['Antigravity', 'Kiro']);
    expect(planOfHarness('dsh')).toBe('dsh');
  });
});

describe('screenTitle: a screen name on one line', () => {
  it("joins the email with the person's own word, or with the second tag", () => {
    expect(screenTitle({ name: 'kim@example.com' })).toBe('kim@example.com');
    expect(screenTitle({ name: 'kim@example.com', own: 'laptop' })).toBe('kim@example.com · laptop');
    expect(screenTitle({ name: 'kim@example.com', also: 'Studio Co' })).toBe('kim@example.com · Studio Co');
  });
});
