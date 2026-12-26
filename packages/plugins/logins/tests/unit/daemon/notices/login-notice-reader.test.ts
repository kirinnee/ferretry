import { describe, expect, it } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { LoginView } from '../../../../contract/index.ts';
import { loginNoticeReader } from '../../../../daemon/lib/notices/index.ts';

const view = (over: Record<string, unknown>) => ({ id: 'claude-4', ...over }) as unknown as LoginView;
const ended = { signIn: 3, reason: 'revoked' as const, since: '2026-12-08T17:00:00.000Z' as Instant };
const ferret = (login: string | undefined) => ({ login }) as never;

describe('the notice reader', () => {
  it('counts live ferrets per ended login (not other logins), and carries label, counter and token issue time', async () => {
    const reader = loginNoticeReader({
      list: async () => ({ logins: [view({ label: 'Work', signInCounter: 3, ended }), view({ id: 'tok' })] }),
      tokenIssuedAt: id => (id === 'tok' ? ('2026-01-01T00:00:00.000Z' as Instant) : undefined),
      ferrets: () => ({
        list: async filter => {
          expect(filter).toEqual({ live: true });
          return [ferret('claude-4'), ferret('claude-4'), ferret('other'), ferret(undefined)];
        },
      }),
    });
    const [first, second] = await reader.rows();
    expect(first).toEqual({ id: 'claude-4', label: 'Work', signInCounter: 3, ended, waiting: 2 });
    expect(second).toEqual({ id: 'tok', tokenIssuedAt: '2026-01-01T00:00:00.000Z' as Instant });
  });

  it("marks the login kept in the person's own terminal, and counts its ferrets once", async () => {
    const reader = loginNoticeReader({
      list: async () => ({
        logins: [
          view({ id: 'mine', sharedWithTerminal: true, ended }),
          view({ id: 'other', sharedWithTerminal: false }),
        ],
      }),
      tokenIssuedAt: () => undefined,
      ferrets: () => ({ list: async () => [ferret('mine'), ferret('mine'), ferret('mine')] }),
    });
    const [mine, other] = await reader.rows();
    expect(mine).toEqual({ id: 'mine', ended, terminal: true, waiting: 3 });
    expect(other?.terminal).toBeUndefined();
  });

  it('reads no ferrets as none waiting, and never throws', async () => {
    const off = loginNoticeReader({
      list: async () => ({ logins: [view({ ended })] }),
      tokenIssuedAt: () => undefined,
      ferrets: () => undefined,
    });
    expect((await off.rows())[0]?.waiting).toBe(0);
    const broken = loginNoticeReader({
      list: async () => ({ logins: [view({ ended })] }),
      tokenIssuedAt: () => undefined,
      ferrets: () => ({
        list: async () => {
          throw new Error('down');
        },
      }),
    });
    expect((await broken.rows())[0]?.waiting).toBe(0);
  });
});
