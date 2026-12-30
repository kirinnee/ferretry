import { describe, expect, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { NoticesState } from '../../../../contract/index.ts';
import { ENDED_QUIET_URGENCY } from '../../../../contract/ended-urgency.ts';
import { LoginNotices, type LoginNoticeRow } from '../../../../daemon/lib/notices/index.ts';
import { movesAllowedWords } from '../../../../daemon/lib/notices/moves-allowed.ts';

const login = (id: string, moves?: LoginNoticeRow['moves'], harness = 'claude-code'): LoginNoticeRow => ({
  ...{ id, harness, signInCounter: 1 },
  ...(moves === undefined ? {} : { moves }),
});
const TWO = [login('home', 'unset'), login('work', 'unset')];

const world = (rows: readonly LoginNoticeRow[]) => {
  const store = new StubAsksV2Store();
  const asks = store.view('logins');
  const held = { rows, state: { format: 1, raised: {}, tokenReminded: {}, subscriptionReminded: {} } as NoticesState };
  const warned: string[] = [];
  const pass = async (view: typeof asks = asks) =>
    await new LoginNotices({
      asks: () => view,
      reader: { rows: async () => held.rows },
      memory: {
        read: async () => held.state,
        write: async next => {
          held.state = next;
        },
      },
      nowMs: () => Date.parse('2026-12-30T07:00:00.000Z'),
      warn: message => void warned.push(message),
    }).reconcile();
  const lines = async () =>
    (await asks.find({ keyPrefix: 'logins.moves-allowed', state: ['open', 'answered', 'dismissed'] })).rows;
  return { store, asks, held, warned, pass, lines };
};

describe('the one line about ferrets that move by themselves now', () => {
  it('is said once, quietly, with the way to keep a login out', async () => {
    const w = world(TWO);
    expect((await w.pass()).raised).toBe(1);
    expect((await w.pass()).raised).toBe(0);
    const [line, ...more] = await w.lines();
    expect(more).toEqual([]);
    expect(line).toMatchObject({
      title: 'Ferrets may now move between your logins',
      state: 'open',
      urgency: ENDED_QUIET_URGENCY,
    });
    const whole = await w.asks.show(line?.id as never);
    expect(whole?.context?.split('\n')).toEqual([
      'You never set this for these logins, so they are allowed now:',
      '- home',
      '- work',
      'If you had switched one off before, switch it off once more.',
      'To keep a login out, for example one of a company, open it in Settings › Logins and turn off "Allow automatic moves".',
    ]);
  });

  it('never comes back: not when it was put away, not when a login goes, and not when only Asks or only Logins remembers it', async () => {
    const w = world(TWO);
    await w.pass();
    const [line] = await w.lines();
    await w.store.view('agenda').answer(line?.id as never, { effect: 'dismiss' }, { requestId: 'away', by: 'host' });
    await w.pass();
    w.held.rows = [login('home', 'unset'), login('new', 'unset')];
    await w.pass();
    expect(await w.lines()).toHaveLength(1);

    w.held.state = { format: 1, raised: {}, tokenReminded: {}, subscriptionReminded: {} };
    expect((await w.pass()).raised).toBe(0);
    expect(await w.lines()).toHaveLength(1);

    const forgotten = world(TWO);
    forgotten.held.state = w.held.state;
    await forgotten.pass();
    expect(await forgotten.lines()).toEqual([]);
  });

  it('is not said where it changes nothing', () => {
    for (const rows of [
      [],
      [login('home', 'unset')],
      // Every answer was written by somebody; one login is out; two tools never swap a ferret.
      [login('home', 'set'), login('work', 'set')],
      [login('home', 'unset'), login('work')],
      [login('home', 'unset'), login('work', 'unset', 'codex')],
    ])
      expect(movesAllowedWords(rows)).toBeUndefined();
  });

  it('names by its own name each login nobody answered for, and no other: twenty at most, then how many more', () => {
    const named = (rows: readonly LoginNoticeRow[]) =>
      movesAllowedWords(rows)
        ?.context?.split('\n')
        .filter(line => line.startsWith('- '));
    const work = { ...login('a1', 'unset'), label: 'The work login' };
    expect(named([login('home', 'set'), work, login('out'), login('alone', 'unset', 'codex')])).toEqual([
      '- The work login',
    ]);
    const many = named(Array.from({ length: 23 }, (_, index) => login(`l${String(index)}`, 'unset')));
    expect(many).toHaveLength(21);
    expect(many?.at(-1)).toBe('- and 3 more');
  });

  it('is tried again at the next pass when Asks cannot take it, and that is warned about', async () => {
    const w = world(TWO);
    const broken = new Proxy(w.asks, {
      get: (target, name) =>
        name === 'raise'
          ? async () => await Promise.reject(new Error('asks is away'))
          : (Reflect.get(target, name) as (...args: unknown[]) => unknown).bind(target),
    });
    expect((await w.pass(broken)).raised).toBe(0);
    expect(w.warned).toEqual(['the line about automatic moves could not be written']);
    expect((await w.pass()).raised).toBe(1);
  });
});
