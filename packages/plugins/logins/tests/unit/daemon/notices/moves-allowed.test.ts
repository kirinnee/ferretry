import { describe, expect, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { LoginFile, NoticesState } from '../../../../contract/index.ts';
import { noLoginFile } from '../../../../daemon/lib/config.ts';
import { ENDED_QUIET_URGENCY } from '../../../../contract/ended-urgency.ts';
import { LoginNotices, type LoginNoticeRow } from '../../../../daemon/lib/notices/index.ts';
import { autoMoveAnswers, movesAllowedWords, movesFrom } from '../../../../daemon/lib/notices/moves-allowed.ts';

const login = (id: string, moves?: LoginNoticeRow['moves'], place = 'claude-code anthropic '): LoginNoticeRow => ({
  ...{ id, place, signInCounter: 1 },
  ...(moves === undefined ? {} : { moves }),
});
const TWO = [login('home', 'unset'), login('work', 'unset')];
const NOW = Date.parse('2026-12-30T07:00:00.000Z');
const HOUR = 3_600_000;
const EMPTY: NoticesState = { format: 1, raised: {}, tokenReminded: {}, subscriptionReminded: {} };

const world = (rows: readonly LoginNoticeRow[], noLoginEver?: () => Promise<boolean>) => {
  const store = new StubAsksV2Store();
  const asks = store.view('logins');
  const held = { rows, state: EMPTY, unread: false, now: NOW };
  const warned: string[] = [];
  const view = { current: asks as typeof asks | undefined };
  const made = () =>
    new LoginNotices({
      asks: () => view.current,
      reader: {
        rows: async () => {
          if (held.unread) throw new Error('the logins could not be read');
          return held.rows;
        },
      },
      memory: {
        read: async () => held.state,
        write: async next => {
          held.state = next;
        },
      },
      nowMs: () => held.now,
      ...(noLoginEver === undefined ? {} : { noLoginEver }),
      warn: message => void warned.push(message),
    });
  let notices = made();
  const pass = async () => await notices.reconcile();
  const lines = async () =>
    (await asks.find({ keyPrefix: 'logins.moves-allowed', state: ['open', 'answered', 'dismissed'] })).rows;
  const context = async () => (await asks.show((await lines())[0]?.id as never))?.context?.split('\n');
  const restart = () => {
    notices = made();
  };
  return { store, asks, held, warned, view, pass, lines, context, restart };
};

describe('the one line about ferrets that move by themselves now', () => {
  it('is said once, quietly, with the time the moves begin and the way to keep a login out', async () => {
    const w = world(TWO);
    expect(movesFrom(w.held.state)).toBeUndefined();
    expect((await w.pass()).raised).toBe(1);
    w.held.now = NOW + HOUR;
    expect((await w.pass()).raised).toBe(0);
    const [line, ...more] = await w.lines();
    expect(more).toEqual([]);
    expect(line).toMatchObject({
      title: 'Ferrets may now move between your logins',
      state: 'open',
      urgency: ENDED_QUIET_URGENCY,
    });
    expect((await w.asks.show(line?.id as never))?.why).toContain('From Wed 12:00 AM PST on, when a login is used up');
    expect(await w.context()).toEqual([
      'You never set this for these logins, so they are allowed from then on:',
      '- home',
      '- work',
      'If you had switched one off before, switch it off once more.',
      'To keep a login out, for example one of a company, open it in Settings › Logins and turn off "Allow automatic moves".',
    ]);
    // The hour runs from the moment the line stood, whatever is looked at later.
    expect(movesFrom(w.held.state)).toBe(NOW + HOUR);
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
    expect(movesFrom(w.held.state)).toBe(NOW + HOUR);

    // Only this record is lost: the hour counts from the time the line itself says.
    w.held.state = EMPTY;
    w.held.now = NOW + 9 * HOUR;
    expect((await w.pass()).raised).toBe(0);
    expect(await w.lines()).toHaveLength(1);
    expect(movesFrom(w.held.state)).toBe(Date.parse(line?.at ?? '') + HOUR);

    const forgotten = world(TWO);
    forgotten.held.state = w.held.state;
    await forgotten.pass();
    expect(await forgotten.lines()).toEqual([]);
  });

  it('is not said where it changes nothing', () => {
    for (const rows of [
      [],
      [login('home', 'unset')],
      // Every answer was written by somebody; one login is out; two tools, two makers or two addresses never swap a ferret by themselves.
      [login('home', 'set'), login('work', 'set')],
      [login('home', 'unset'), login('work')],
      [login('home', 'unset'), login('work', 'unset', 'codex openai ')],
      [login('home', 'unset'), login('key', 'unset', 'claude-code zai ')],
      [login('home', 'unset'), login('work', 'unset', 'claude-code anthropic https://gateway.example.com')],
    ])
      expect(movesAllowedWords(rows, NOW)).toBeUndefined();
  });

  it('names by its own name each login nobody answered for, and no other: twenty at most, then how many more', () => {
    const named = (rows: readonly LoginNoticeRow[]) =>
      movesAllowedWords(rows, NOW)
        ?.context?.split('\n')
        .filter(line => line.startsWith('- '));
    const work = { ...login('a1', 'unset'), label: 'The work login' };
    expect(named([login('home', 'set'), work, login('out')])).toEqual(['- The work login']);
    const many = named(Array.from({ length: 23 }, (_, index) => login(`l${String(index)}`, 'unset')));
    expect(many).toHaveLength(21);
    expect(many?.at(-1)).toBe('- and 3 more');
  });

  it('names a login that has nobody to swap with yet too: a second one may come when the hour is long over, and nothing says it again', () => {
    const words = (more: readonly LoginNoticeRow[]) =>
      movesAllowedWords([...TWO, ...more], NOW)
        ?.context?.split('\n')
        .slice(3, -2);
    expect(words([login('company', 'unset', 'codex openai ')])).toEqual([
      'The same holds for these, once there is another login for them to swap with:',
      '- company',
    ]);
    // One with a written answer, one that is out, and a key made by hand, which nobody can ever swap with, need no word.
    expect(
      words([
        login('said', 'set', 'codex openai '),
        login('out', undefined, 'codex openai '),
        login('key', 'unset', 'claude-code login:key '),
      ]),
    ).toEqual([]);
  });

  it('lets nothing move while Asks cannot take it, however long that is, and is tried again at the next look', async () => {
    const w = world(TWO);
    w.view.current = new Proxy(w.asks, {
      get: (target, name) =>
        name === 'raise'
          ? async () => await Promise.reject(new Error('asks is away'))
          : (Reflect.get(target, name) as (...args: unknown[]) => unknown).bind(target),
    });
    expect((await w.pass()).raised).toBe(0);
    expect(w.warned).toEqual(['the line about automatic moves could not be written']);
    w.held.now = NOW + 5 * HOUR;
    await w.pass();
    expect(movesFrom(w.held.state)).toBeUndefined();
    w.view.current = w.asks;
    expect((await w.pass()).raised).toBe(1);
    expect(movesFrom(w.held.state)).toBe(NOW + 6 * HOUR);
  });
});

describe('a computer set up fresh', () => {
  it('is one only where it is proved that no login file stands: a file by name alone, a broken one too, is one, and not read yet is no proof', () => {
    const files = (names: readonly string[] | undefined) => noLoginFile({ names: () => names } as never);
    expect(files([])).toBe(true);
    expect(files(['home'])).toBe(false);
    expect(files(undefined)).toBe(false);
    expect(noLoginFile({} as never)).toBe(false);
  });

  it('has no hour, and its line names no time and speaks of no switch turned before', async () => {
    const w = world([], async () => true);
    w.view.current = undefined;
    await w.pass();
    expect(movesFrom(w.held.state)).toBe(0);
    w.view.current = w.asks;
    w.held.rows = TWO;
    expect((await w.pass()).raised).toBe(1);
    expect(movesFrom(w.held.state)).toBe(0);
    expect(await w.context()).toEqual([
      'You never set this for these logins, so they are allowed:',
      '- home',
      '- work',
      expect.stringContaining('To keep a login out'),
    ]);
  });

  it('is only one where that is proved at the FIRST look: a look that could not read, or a proof that comes later, leaves the hour', async () => {
    let proof: () => Promise<boolean> = async () => await Promise.reject(new Error('unreadable'));
    const w = world([], async () => await proof());
    w.held.unread = true;
    await expect(w.pass()).rejects.toThrow('could not be read');
    proof = async () => true;
    w.held.unread = false;
    w.held.rows = TWO;
    await w.pass();
    expect(movesFrom(w.held.state)).toBe(NOW + HOUR);
    // The next start asks for no proof any more: the line stood here.
    w.restart();
    await w.pass();
    expect(movesFrom(w.held.state)).toBe(NOW + HOUR);
  });
});

describe('what is said about each login', () => {
  const files = new Map(
    Object.entries({ yes: true, no: false, unset: undefined, broken: true }).map(
      ([id, allowAutoMove]) =>
        [id, { harness: 'claude-code', store: 'ferretry', allowAutoMove } as unknown as LoginFile] as const,
    ),
  );
  const addresses = { yes: '', unset: '' };
  const answers = (raised: Record<string, number>) => autoMoveAnswers(files, id => id !== 'broken', { raised });

  it('tells a yes in words from nothing said, leaves out one taken out or not in effect, and says from when', () => {
    expect(answers({})).toEqual({ logins: { yes: 'yes', unset: 'unset' }, addresses });
    expect(answers({ 'moves:allowed': NOW })).toEqual({
      ...{ logins: { yes: 'yes', unset: 'unset' }, addresses },
      from: NOW + HOUR,
    });
    expect(answers({ 'moves:fresh': 1 }).from).toBe(0);
  });
});
