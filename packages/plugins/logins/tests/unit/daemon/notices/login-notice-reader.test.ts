import { describe, expect, it } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { LoginView } from '../../../../contract/index.ts';
import { loginNoticeReader } from '../../../../daemon/lib/notices/index.ts';
import { movePlace } from '../../../../daemon/lib/notices/moves-allowed.ts';

const view = (over: Record<string, unknown>) =>
  ({ id: 'claude-4', harness: 'claude-code', store: 'ferretry', ...over }) as unknown as LoginView;
const HOME = 'claude-code anthropic ';
const ended = { signIn: 3, reason: 'revoked' as const, since: '2026-12-08T17:00:00.000Z' as Instant };
const ferret = (login: string | undefined, id = 'f-0') => ({ id, login }) as never;

describe('the notice reader', () => {
  it('counts live ferrets per ended login (not other logins), and carries label, counter and token issue time', async () => {
    const reader = loginNoticeReader({
      list: async () => ({ logins: [view({ label: 'Work', signInCounter: 3, ended }), view({ id: 'tok' })] }),
      tokenIssuedAt: id => (id === 'tok' ? ('2026-01-01T00:00:00.000Z' as Instant) : undefined),
      ...{ movesSet: () => false, address: () => '' },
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
      place: HOME,
      signInCounter: 3,
      ended,
      waiting: 2,
      waiters: ['f-1', 'f-2'],
    });
    expect(second).toEqual({ id: 'tok', place: HOME, tokenIssuedAt: '2026-01-01T00:00:00.000Z' as Instant });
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
      address: id => (id === 'out' ? 'https://gateway.example.com' : ''),
      ferrets: () => undefined,
    });
    expect(await reader.rows()).toEqual([
      { id: 'set', place: HOME, moves: 'set' },
      { id: 'unset', place: HOME, moves: 'unset' },
      { id: 'out', place: 'codex openai https://gateway.example.com' },
    ]);
  });

  it('says where the ferrets of a login can go at all: the tool, the maker and the address, and a key made by hand is a maker of its own', () => {
    const preset = (id: string) => ({ preset: { id, label: id, docs: 'https://example.com' } });
    expect(
      [
        view({ provider: 'anthropic' }),
        view({ store: 'environment', provider: 'anthropic' }),
        view({ id: 'plan', store: 'environment', environment: preset('zai') }),
        view({ id: 'key', store: 'environment', environment: {} }),
      ].map(login => movePlace(login, '')),
    ).toEqual([HOME, HOME, 'claude-code zai ', 'claude-code login:key ']);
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
      ...{ movesSet: () => false, address: () => '' },
      ferrets: () => ({ list: async () => [ferret('mine', 'f-1'), ferret('mine', 'f-2'), ferret('mine', 'f-3')] }),
    });
    const [mine, other] = await reader.rows();
    expect(mine).toEqual({
      id: 'mine',
      place: HOME,
      ended,
      terminal: true,
      waiting: 3,
      waiters: ['f-1', 'f-2', 'f-3'],
    });
    expect(other?.terminal).toBeUndefined();
  });

  it('names nobody when the ferrets were read and none is on it', async () => {
    const reader = loginNoticeReader({
      list: async () => ({ logins: [view({ ended })] }),
      tokenIssuedAt: () => undefined,
      ...{ movesSet: () => false, address: () => '' },
      ferrets: () => ({ list: async () => [] }),
    });
    expect((await reader.rows())[0]).toMatchObject({ waiting: 0, waiters: [] });
  });

  it('reads no ferrets as NOT COUNTED (the count is left out, so the item is raised loud) without naming any, and never throws', async () => {
    const off = loginNoticeReader({
      list: async () => ({ logins: [view({ ended })] }),
      tokenIssuedAt: () => undefined,
      ...{ movesSet: () => false, address: () => '' },
      ferrets: () => undefined,
    });
    expect((await off.rows())[0]).not.toHaveProperty('waiting');
    expect((await off.rows())[0]).not.toHaveProperty('waiters');
    const broken = loginNoticeReader({
      list: async () => ({ logins: [view({ ended })] }),
      tokenIssuedAt: () => undefined,
      ...{ movesSet: () => false, address: () => '' },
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
