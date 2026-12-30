import { describe, expect, it } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { LoginView } from '../../../../contract/index.ts';
import { loginNoticeReader } from '../../../../daemon/lib/notices/index.ts';

const view = (over: Record<string, unknown>) => ({ id: 'claude-4', ...over }) as unknown as LoginView;
const ended = { signIn: 3, reason: 'revoked' as const, since: '2026-12-08T17:00:00.000Z' as Instant };
const ferret = (login: string | undefined, id = 'f-0') => ({ id, login }) as never;

describe('the notice reader', () => {
  it('counts live ferrets per ended login (not other logins), and carries label, counter and token issue time', async () => {
    const reader = loginNoticeReader({
      list: async () => ({ logins: [view({ label: 'Work', signInCounter: 3, ended }), view({ id: 'tok' })] }),
      tokenIssuedAt: id => (id === 'tok' ? ('2026-01-01T00:00:00.000Z' as Instant) : undefined),
      movesSet: () => false,
      ferrets: () => ({
        list: async filter => {
          expect(filter).toEqual({ live: true });
          return [ferret('claude-4', 'f-1'), ferret('claude-4', 'f-2'), ferret('other'), ferret(undefined)];
        },
      }),
    });
    const [first, second] = await reader.rows();
    expect(first).toEqual({
      id: 'claude-4',
      label: 'Work',
      signInCounter: 3,
      ended,
      waiting: 2,
      waiters: ['f-1', 'f-2'],
    });
    expect(second).toEqual({ id: 'tok', tokenIssuedAt: '2026-01-01T00:00:00.000Z' as Instant });
  });

  it('says of a login whose ferrets may move by themselves whether anybody ever set it, and nothing of one that is out', async () => {
    const reader = loginNoticeReader({
      list: async () => ({
        logins: [
          view({ id: 'set', harness: 'claude-code', allowAutoMove: true }),
          view({ id: 'unset', harness: 'claude-code', allowAutoMove: true }),
          view({ id: 'out', harness: 'codex' }),
        ],
      }),
      tokenIssuedAt: () => undefined,
      movesSet: id => id === 'set',
      ferrets: () => undefined,
    });
    expect(await reader.rows()).toEqual([
      { id: 'set', harness: 'claude-code', moves: 'set' },
      { id: 'unset', harness: 'claude-code', moves: 'unset' },
      { id: 'out', harness: 'codex' },
    ]);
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
      movesSet: () => false,
      ferrets: () => ({ list: async () => [ferret('mine', 'f-1'), ferret('mine', 'f-2'), ferret('mine', 'f-3')] }),
    });
    const [mine, other] = await reader.rows();
    expect(mine).toEqual({ id: 'mine', ended, terminal: true, waiting: 3, waiters: ['f-1', 'f-2', 'f-3'] });
    expect(other?.terminal).toBeUndefined();
  });

  it('names nobody when the ferrets were read and none is on it', async () => {
    const reader = loginNoticeReader({
      list: async () => ({ logins: [view({ ended })] }),
      tokenIssuedAt: () => undefined,
      movesSet: () => false,
      ferrets: () => ({ list: async () => [] }),
    });
    expect((await reader.rows())[0]).toMatchObject({ waiting: 0, waiters: [] });
  });

  it('reads no ferrets as NOT COUNTED (the count is left out, so the item is raised loud) without naming any, and never throws', async () => {
    const off = loginNoticeReader({
      list: async () => ({ logins: [view({ ended })] }),
      tokenIssuedAt: () => undefined,
      movesSet: () => false,
      ferrets: () => undefined,
    });
    expect((await off.rows())[0]).not.toHaveProperty('waiting');
    expect((await off.rows())[0]).not.toHaveProperty('waiters');
    const broken = loginNoticeReader({
      list: async () => ({ logins: [view({ ended })] }),
      tokenIssuedAt: () => undefined,
      movesSet: () => false,
      ferrets: () => ({
        list: async () => {
          throw new Error('down');
        },
      }),
    });
    expect((await broken.rows())[0]).not.toHaveProperty('waiting');
    expect((await broken.rows())[0]).not.toHaveProperty('waiters');
  });
});
