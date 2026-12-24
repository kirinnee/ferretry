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

  it('a runtime moved to another login, or removed, takes one off its login', () => {
    expect(
      takesRuntimeOffItsLogin(base, model({ one: { credential: 'claude-b' }, two: { credential: 'claude-a' } })),
    ).toBe(true);
    expect(takesRuntimeOffItsLogin(base, model({ one: { credential: 'claude-a' } }))).toBe(true);
  });

  it('a runtime put into a shell it was not in is held too', () => {
    expect(
      takesRuntimeOffItsLogin(
        base,
        model({ one: { credential: 'claude-a', shell: 'sandbox' }, two: { credential: 'claude-a' } }),
      ),
    ).toBe(true);
  });

  it('a change that leaves every runtime on its login asks nothing: a runtime added, the same set, a profile change', () => {
    expect(takesRuntimeOffItsLogin(base, base)).toBe(false);
    expect(
      takesRuntimeOffItsLogin(
        base,
        model({ one: { credential: 'claude-a' }, two: { credential: 'claude-a' }, three: { credential: 'claude-b' } }),
      ),
    ).toBe(false);
  });
});
