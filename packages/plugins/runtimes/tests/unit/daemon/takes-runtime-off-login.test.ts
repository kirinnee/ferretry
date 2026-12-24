import { describe, expect, it } from 'bun:test';
import { takesRuntimeOffItsLogin } from '../../../daemon/lib/service/apply-bracket.ts';
import { parseAccountModel } from '../../../daemon/lib/account/schema.ts';

const model = (runtimes: Record<string, { credential: string; profile?: string; shell?: string }>) =>
  parseAccountModel({
    version: 1,
    credentials: {
      'claude-a': { harness: 'claude', store: 'ferretry' },
      'claude-b': { harness: 'claude', store: 'ferretry' },
    },
    components: {},
    profiles: { plain: {} },
    runtimes: Object.fromEntries(
      Object.entries(runtimes).map(([name, runtime]) => [name, { profile: 'plain', ...runtime }]),
    ),
  } as never);

describe('takesRuntimeOffItsLogin: the same rule the config layer judges the runtime files by', () => {
  const base = model({ one: { credential: 'claude-a' }, two: { credential: 'claude-a' } });

  const asks = (after: typeof base) => takesRuntimeOffItsLogin(base, after, ['claude-a', 'claude-b']);

  it('a runtime moved to another login, or removed, takes one off its login', () => {
    expect(asks(model({ one: { credential: 'claude-b' }, two: { credential: 'claude-a' } }))).toBe(true);
    expect(asks(model({ one: { credential: 'claude-a' } }))).toBe(true);
  });

  it('a runtime put into a shell it was not in is held too', () => {
    expect(asks(model({ one: { credential: 'claude-a', shell: 'sandbox' }, two: { credential: 'claude-a' } }))).toBe(
      true,
    );
  });

  it('a change that leaves every runtime on its login asks nothing: a runtime added, the same set, a profile change', () => {
    expect(asks(base)).toBe(false);
    expect(
      asks(
        model({ one: { credential: 'claude-a' }, two: { credential: 'claude-a' }, three: { credential: 'claude-b' } }),
      ),
    ).toBe(false);
  });

  it('a new runtime under the name of another login’s own runtime is held, and so is a rename: its old file goes away', () => {
    const with3 = (credential: string) =>
      model({ one: { credential: 'claude-a' }, two: { credential: 'claude-a' }, 'claude-b': { credential } });
    expect(asks(with3('claude-a'))).toBe(true);
    expect(asks(with3('claude-b'))).toBe(false);
    expect(asks(model({ one: { credential: 'claude-a' }, three: { credential: 'claude-a' } }))).toBe(true);
  });
});
