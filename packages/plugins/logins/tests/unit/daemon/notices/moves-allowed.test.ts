import { describe, expect, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { JobsUnderMoves, LoginFile, NoticesState } from '../../../../contract/index.ts';
import { noLoginFile } from '../../../../daemon/lib/config.ts';
import { ENDED_QUIET_URGENCY } from '../../../../contract/ended-urgency.ts';
import { LoginNotices, type LoginNoticeRow } from '../../../../daemon/lib/notices/index.ts';
import {
  autoMoveAnswers,
  jobsStoppedFrom,
  jobsWords,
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

/** Who answers what the settings say of jobs in the way; `undefined`: nobody brought an answer yet. */
type AboutJobs = () => (() => Promise<JobsUnderMoves | undefined>) | undefined;
const NO: JobsUnderMoves = { says: 'no', minutes: 5 };
const UNSET: JobsUnderMoves = { says: 'unset', minutes: 5 };
const HOLD: AboutJobs = () => async () => NO;
const STOP: AboutJobs = () => async () => UNSET;

const world = (
  rows: readonly LoginNoticeRow[],
  noLoginEver?: () => Promise<boolean>,
  aboutJobs?: AboutJobs,
  daemonId?: string,
) => {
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
      ...(daemonId === undefined ? {} : { daemonId }),
      ...(noLoginEver === undefined ? {} : { noLoginEver }),
      ...(aboutJobs === undefined ? {} : { aboutJobs }),
      warn: message => void warned.push(message),
    });
  let notices = made();
  const pass = async () => await notices.reconcile();
  const said = async (key: string) =>
    (await asks.find({ keyPrefix: key, state: ['open', 'answered', 'dismissed'] })).rows;
  const lines = async () => await said('logins.moves-allowed');
  const jobs = async () => await said('logins.moves-jobs');
  const stopped = async () => await said('logins.moves-stop-jobs');
  const contextOf = async (row: { readonly id: string } | undefined) => (await asks.show(row?.id as never))?.context;
  const context = async () => (await contextOf((await lines())[0]))?.split('\n');
  const restart = () => {
    notices = made();
  };
  return { store, asks, held, warned, view, made, pass, lines, jobs, stopped, contextOf, context, restart };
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
    expect(answers({ 'moves:jobs-stop': NOW }).jobsFrom).toBe(NOW + HOUR);
    expect(answers({ 'moves:fresh': 1 })).toMatchObject({ from: 0, jobsFrom: 0 });
  });
});

describe('the same line where the settings keep background jobs in the way', () => {
  const STILL = 'Background jobs still hold a move on this computer.';
  const WAY = 'To change that, open Settings › Warden and tick "Stop its background jobs if they are in the way".';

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
    for (const answer of [async () => undefined, async () => await Promise.reject(new Error('the file is away'))]) {
      const [w, plain] = [world(TWO, undefined, () => answer), world(TWO)];
      await w.pass();
      await plain.pass();
      expect(await w.contextOf((await w.lines())[0])).toBe((await plain.contextOf((await plain.lines())[0])) as string);
      expect(await w.jobs()).toEqual([]);
      expect(w.held.state.raised).toEqual({ 'moves:allowed': NOW });
    }
  });

  it('waits one pass for whoever knows, so it is one line and not two, and no longer', async () => {
    let answer: (() => Promise<JobsUnderMoves>) | undefined;
    const late = world(TWO, undefined, () => answer);
    const notices = late.made();
    expect((await notices.reconcile()).raised).toBe(0);
    answer = async () => NO;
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
      for (const jobs of [NO, UNSET]) expect(jobsWords(rows, { ...jobs, from: NOW })).toBeUndefined();
    for (const jobs of [NO, UNSET, { ...UNSET, minutes: 60 }]) {
      const words = jobsWords([login('home', 'set'), login('work', 'set')], { ...jobs, from: NOW });
      expect(words?.subject.length).toBeLessThanOrEqual(50);
      expect(words?.why.length).toBeLessThanOrEqual(160);
    }
  });
});

describe('the same line where nothing is said of background jobs: they are stopped, an hour after it stands', () => {
  const STOPPED = 'Background jobs that hold a move are stopped after five minutes';
  const TOLD = 'The ferret is told how to start them again.';
  const WAY =
    'To let them hold a move, open Settings › Warden and untick "Stop its background jobs if they are in the way".';

  it('says it in the one line about moves where that was not said yet, and the hour of both is the same', async () => {
    const w = world(TWO, undefined, STOP);
    expect((await w.pass()).raised).toBe(1);
    expect((await w.pass()).raised).toBe(0);
    const [line, ...more] = await w.lines();
    expect([more, await w.stopped(), await w.jobs()]).toEqual([[], [], []]);
    expect((await w.contextOf(line))?.split('\n').at(-1)).toBe(`${STOPPED}, also from then on. ${TOLD} ${WAY}`);
    expect(jobsStoppedFrom(w.held.state)).toBe(NOW + HOUR);
    expect(movesFrom(w.held.state)).toBe(NOW + HOUR);
  });

  it('says it alone, once, to an owner who was told of the moves before, and counts from there', async () => {
    const told = { ...EMPTY, raised: { 'moves:allowed': NOW - 5 * HOUR } };
    const w = world(TWO, undefined, STOP);
    w.held.state = told;
    expect(jobsStoppedFrom(told)).toBeUndefined();
    expect((await w.pass()).raised).toBe(1);
    w.held.now += 2 * HOUR;
    w.restart();
    expect((await w.pass()).raised).toBe(0);
    const [line, ...more] = await w.stopped();
    expect([more, await w.jobs(), await w.lines()]).toEqual([[], [], []]);
    expect(line).toMatchObject({ title: 'Background jobs no longer hold a move', urgency: ENDED_QUIET_URGENCY });
    expect(await w.contextOf(line)).toMatch(/^This begins .+\. To let them hold a move, /u);
    expect(jobsStoppedFrom(w.held.state)).toBe(NOW + HOUR);
  });

  it('says one of the two and never both: a "no" that is written after it is the owner’s own answer', async () => {
    let says = UNSET;
    const w = world([login('home', 'set'), login('work', 'set')], undefined, () => async () => says);
    await w.pass();
    says = NO;
    expect((await w.pass()).raised).toBe(0);
    expect(await w.jobs()).toEqual([]);
    expect(await w.stopped()).toHaveLength(1);
  });

  it('says nothing on a computer set up fresh, where jobs are stopped from the start', async () => {
    const w = world([], async () => true, STOP);
    await w.pass();
    w.held.rows = TWO;
    await w.pass();
    await w.pass();
    expect(await w.stopped()).toEqual([]);
    expect(await w.contextOf((await w.lines())[0])).not.toContain(STOPPED);
    expect(jobsStoppedFrom(w.held.state)).toBe(0);
  });

  it('names the minutes the settings hold', () => {
    const rows = [login('home', 'set'), login('work', 'set')];
    const after = (minutes: number) => jobsWords(rows, { says: 'unset', minutes, from: NOW })?.why;
    expect([1, 5, 20].map(minutes => /after (.+?)\./u.exec(after(minutes) ?? '')?.[1])).toEqual([
      'one minute',
      'five minutes',
      '20 minutes',
    ]);
  });
});

describe('the way to the page of Settings that a line names', () => {
  const MACHINE = 'machine-1';
  const LOGINS = '[Settings › Logins](/d/machine-1/settings/logins/logins)';
  const WARDEN = '[Settings › Warden](/d/machine-1/settings/warden)';
  const BOX = '"Stop its background jobs if they are in the way"';

  it('links the page of the logins in the line about moves, of the computer that says it', async () => {
    const w = world(TWO, undefined, undefined, MACHINE);
    await w.pass();
    expect((await w.context())?.at(-1)).toBe(
      `To keep a login out, for example one of a company, open it in ${LOGINS} and turn off "Allow automatic moves".`,
    );
  });

  it('links the Warden, and not the logins, where the line speaks of the box for background jobs', async () => {
    const hold = world(TWO, undefined, HOLD, MACHINE);
    await hold.pass();
    const held = (await hold.context()) ?? [];
    expect(held.at(-1)).toBe(
      `Background jobs still hold a move on this computer. To change that, open ${WARDEN} and tick ${BOX}.`,
    );
    expect(held.filter(line => line.includes(LOGINS))).toHaveLength(1);

    const stop = world(TWO, undefined, STOP, MACHINE);
    await stop.pass();
    expect(((await stop.context()) ?? []).at(-1)).toContain(
      `To let them hold a move, open ${WARDEN} and untick ${BOX}.`,
    );
  });

  it('links the Warden in the lines about the jobs alone', async () => {
    const answered = [login('home', 'set'), login('work', 'set')];
    const hold = world(answered, undefined, HOLD, MACHINE);
    await hold.pass();
    expect(await hold.contextOf((await hold.jobs())[0])).toBe(`To change that, open ${WARDEN} and tick ${BOX}.`);
    const stop = world(answered, undefined, STOP, MACHINE);
    await stop.pass();
    expect(await stop.contextOf((await stop.stopped())[0])).toMatch(
      /^This begins .+\. To let them hold a move, open \[Settings › Warden\]\(\/d\/machine-1\/settings\/warden\) and untick /u,
    );
  });

  it('puts the id of the computer in the address as one path part, and says the page in words where the id is not known', () => {
    expect(movesAllowedWords(TWO, undefined, undefined, 'a b/c')?.context).toContain(
      '(/d/a%20b%2Fc/settings/logins/logins)',
    );
    expect(movesAllowedWords(TWO)?.context).toContain('open it in Settings › Logins and turn off');
    expect(movesAllowedWords(TWO)?.context).not.toContain('](');
  });

  it('keeps the three names the hour is counted from, and the number of each', async () => {
    const w = world(TWO, undefined, STOP, MACHINE);
    await w.pass();
    expect(Object.keys(w.held.state.raised).sort()).toEqual(['moves:allowed', 'moves:jobs-stop']);
    expect(movesFrom(w.held.state)).toBe(NOW + HOUR);
    expect(jobsStoppedFrom(w.held.state)).toBe(NOW + HOUR);
  });
});
