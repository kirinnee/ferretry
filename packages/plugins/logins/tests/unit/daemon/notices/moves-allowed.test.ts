import { describe, expect, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { LoginFile, NoticesState } from '../../../../contract/index.ts';
import { noLoginFile } from '../../../../daemon/lib/config.ts';
import { ENDED_QUIET_URGENCY } from '../../../../contract/ended-urgency.ts';
import { LoginNotices, type LoginNoticeRow } from '../../../../daemon/lib/notices/index.ts';
import {
  autoMoveAnswers,
  jobsHoldWords,
  movesAllowedWords,
  movesFrom,
} from '../../../../daemon/lib/notices/moves-allowed.ts';

const login = (id: string, moves?: LoginNoticeRow['moves'], place = 'claude-code anthropic '): LoginNoticeRow => ({
  ...{ id, place, signInCounter: 1 },
  ...(moves === undefined ? {} : { moves }),
});
const TWO = [login('home', 'unset'), login('work', 'unset')];
const NOW = Date.parse('2026-12-30T07:00:00.000Z');
const HOUR = 3_600_000;
const EMPTY: NoticesState = { format: 1, raised: {}, tokenReminded: {}, subscriptionReminded: {} };

/** Who answers whether the settings keep jobs in the way; `undefined`: nobody brought an answer yet. */
type JobsHold = () => (() => Promise<boolean>) | undefined;
const HOLD: JobsHold = () => async () => true;

const world = (rows: readonly LoginNoticeRow[], noLoginEver?: () => Promise<boolean>, jobsHold?: JobsHold) => {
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
      ...(jobsHold === undefined ? {} : { jobsHold }),
      warn: message => void warned.push(message),
    });
  let notices = made();
  const pass = async () => await notices.reconcile();
  const said = async (key: string) =>
    (await asks.find({ keyPrefix: key, state: ['open', 'answered', 'dismissed'] })).rows;
  const lines = async () => await said('logins.moves-allowed');
  const jobs = async () => await said('logins.moves-jobs');
  const contextOf = async (row: { readonly id: string } | undefined) => (await asks.show(row?.id as never))?.context;
  const context = async () => (await contextOf((await lines())[0]))?.split('\n');
  const restart = () => {
    notices = made();
  };
  return { store, asks, held, warned, view, made, pass, lines, jobs, contextOf, context, restart };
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

describe('the same line where the settings keep background jobs in the way', () => {
  const STILL = 'Background jobs still hold a move on this computer.';
  const WAY =
    'To change that, open Settings › Warden and tick "Stop its background jobs if they are in the way".';

  it('says both in one line, once, when nobody answered for the logins', async () => {
    const w = world(TWO, undefined, HOLD);
    expect((await w.pass()).raised).toBe(1);
    expect((await w.pass()).raised).toBe(0);
    const [line, ...more] = await w.lines();
    expect(more).toEqual([]);
    expect(await w.jobs()).toEqual([]);
    expect(line?.title).toBe('Ferrets may now move between your logins');
    const words = (await w.contextOf(line))?.split('\n');
    expect(words?.slice(0, 3)).toEqual([
      'You never set this for these logins, so they are allowed from then on:',
      '- home',
      '- work',
    ]);
    expect(words?.at(-1)).toBe(`${STILL} ${WAY}`);
  });

  it('says the jobs alone when every login was answered for', async () => {
    const w = world([login('home', 'set'), login('work', 'set')], undefined, HOLD);
    expect((await w.pass()).raised).toBe(1);
    expect((await w.pass()).raised).toBe(0);
    expect(await w.lines()).toEqual([]);
    const [line, ...more] = await w.jobs();
    expect(more).toEqual([]);
    expect(line).toMatchObject({ title: 'Background jobs still hold a move', urgency: ENDED_QUIET_URGENCY });
    expect(await w.contextOf(line)).toBe(WAY);
  });

  it('says the jobs one time more, never the logins again, to an owner who was told of the logins before', async () => {
    const w = world(TWO);
    await w.pass();
    const [line] = await w.lines();
    await w.store.view('agenda').answer(line?.id as never, { effect: 'dismiss' }, { requestId: 'away', by: 'host' });
    const after = world(TWO, undefined, HOLD);
    after.held.state = w.held.state;
    expect((await after.pass()).raised).toBe(1);
    expect((await after.pass()).raised).toBe(0);
    expect(await after.lines()).toEqual([]);
    expect(await after.jobs()).toHaveLength(1);
    expect(after.held.state.raised).toEqual({ 'moves:allowed': NOW, 'moves:jobs': NOW });
  });

  it('stays word for word as it was when they do not, and says nothing of jobs when the answer fails', async () => {
    for (const answer of [async () => false, async () => await Promise.reject(new Error('the file is away'))]) {
      const [w, plain] = [world(TWO, undefined, () => answer), world(TWO)];
      await w.pass();
      await plain.pass();
      expect(await w.contextOf((await w.lines())[0])).toBe((await plain.contextOf((await plain.lines())[0])) as string);
      expect(await w.jobs()).toEqual([]);
      expect(w.held.state.raised).toEqual({ 'moves:allowed': NOW });
    }
  });

  it('waits one pass for whoever knows, so it is one line and not two, and no longer', async () => {
    let answer: (() => Promise<boolean>) | undefined;
    const late = world(TWO, undefined, () => answer);
    const notices = late.made();
    expect((await notices.reconcile()).raised).toBe(0);
    answer = async () => true;
    expect((await notices.reconcile()).raised).toBe(1);
    expect(await late.contextOf((await late.lines())[0])).toContain(STILL);

    const never = world(TWO, undefined, () => undefined);
    const alone = never.made();
    expect((await alone.reconcile()).raised).toBe(0);
    expect((await alone.reconcile()).raised).toBe(1);
    expect(await never.contextOf((await never.lines())[0])).not.toContain(STILL);
  });

  it('is not said where no ferret can move by itself, and keeps to the lengths of a notice', () => {
    for (const rows of [[], [login('home', 'set')], [login('home', 'set'), login('work', 'set', 'codex openai ')]])
      expect(jobsHoldWords(rows)).toBeUndefined();
    const words = jobsHoldWords([login('home', 'set'), login('work', 'set')]);
    expect(words?.subject.length).toBeLessThanOrEqual(50);
    expect(words?.why.length).toBeLessThanOrEqual(160);
  });
});
