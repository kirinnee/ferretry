import { describe, expect, it } from 'bun:test';
import { chipNames } from '../../../contract/login-names.ts';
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
