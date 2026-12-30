import { describe, expect, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { NoticesState } from '../../../../contract/index.ts';
import { ENDED_QUIET_URGENCY } from '../../../../contract/ended-urgency.ts';
import { LoginNotices, type LoginNoticeRow } from '../../../../daemon/lib/notices/index.ts';
import { jobsHoldWords, movesAllowedWords } from '../../../../daemon/lib/notices/moves-allowed.ts';

const login = (id: string, moves?: LoginNoticeRow['moves'], harness = 'claude-code'): LoginNoticeRow => ({
  ...{ id, harness, signInCounter: 1 },
  ...(moves === undefined ? {} : { moves }),
});
const TWO = [login('home', 'unset'), login('work', 'unset')];

/** Who answers whether the settings keep jobs in the way; `undefined`: nobody brought an answer yet. */
type JobsHold = () => (() => Promise<boolean>) | undefined;
const HOLD: JobsHold = () => async () => true;

const world = (rows: readonly LoginNoticeRow[], jobsHold?: JobsHold) => {
  const store = new StubAsksV2Store();
  const asks = store.view('logins');
  const held = { rows, state: { format: 1, raised: {}, tokenReminded: {}, subscriptionReminded: {} } as NoticesState };
  const warned: string[] = [];
  const start = (view: typeof asks = asks) =>
    new LoginNotices({
      ...(jobsHold === undefined ? {} : { jobsHold }),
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
    });
  const pass = async (view: typeof asks = asks) => await start(view).reconcile();
  const said = async (key: string) =>
    (await asks.find({ keyPrefix: key, state: ['open', 'answered', 'dismissed'] })).rows;
  const lines = async () => await said('logins.moves-allowed');
  const jobs = async () => await said('logins.moves-jobs');
  const context = async (row: { readonly id: string } | undefined) => (await asks.show(row?.id as never))?.context;
  return { store, asks, held, warned, start, pass, lines, jobs, context };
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

describe('the same line where the settings keep background jobs in the way', () => {
  const STILL = 'Background jobs still hold a move on this computer.';
  const WAY =
    'To change that, open Settings › Warden and tick "Stop its background jobs if they are in the way".';

  it('says both in one line, once, when nobody answered for the logins', async () => {
    const w = world(TWO, HOLD);
    expect((await w.pass()).raised).toBe(1);
    expect((await w.pass()).raised).toBe(0);
    const [line, ...more] = await w.lines();
    expect(more).toEqual([]);
    expect(await w.jobs()).toEqual([]);
    expect(line?.title).toBe('Ferrets may now move between your logins');
    const words = (await w.context(line))?.split('\n');
    expect(words?.slice(0, 3)).toEqual([
      'You never set this for these logins, so they are allowed now:',
      '- home',
      '- work',
    ]);
    expect(words?.at(-1)).toBe(`${STILL} ${WAY}`);
  });

  it('says the jobs alone when every login was answered for', async () => {
    const w = world([login('home', 'set'), login('work', 'set')], HOLD);
    expect((await w.pass()).raised).toBe(1);
    expect((await w.pass()).raised).toBe(0);
    expect(await w.lines()).toEqual([]);
    const [line, ...more] = await w.jobs();
    expect(more).toEqual([]);
    expect(line).toMatchObject({ title: 'Background jobs still hold a move', urgency: ENDED_QUIET_URGENCY });
    expect(await w.context(line)).toBe(WAY);
  });

  it('says the jobs one time more, never the logins again, to an owner who was told of the logins before', async () => {
    const w = world(TWO);
    await w.pass();
    const [line] = await w.lines();
    await w.store.view('agenda').answer(line?.id as never, { effect: 'dismiss' }, { requestId: 'away', by: 'host' });
    const after = world(TWO, HOLD);
    after.held.state = w.held.state;
    expect((await after.pass()).raised).toBe(1);
    expect((await after.pass()).raised).toBe(0);
    expect(await after.lines()).toEqual([]);
    expect(await after.jobs()).toHaveLength(1);
    expect(after.held.state.raised).toEqual({ 'moves:allowed': 1, 'moves:jobs': 1 });
  });

  it('stays word for word as it was when they do not, and says nothing of jobs when the answer fails', async () => {
    for (const answer of [async () => false, async () => await Promise.reject(new Error('the file is away'))]) {
      const [w, plain] = [world(TWO, () => answer), world(TWO)];
      await w.pass();
      await plain.pass();
      expect(await w.context((await w.lines())[0])).toBe((await plain.context((await plain.lines())[0])) as string);
      expect(await w.jobs()).toEqual([]);
      expect(w.held.state.raised).toEqual({ 'moves:allowed': 1 });
    }
  });

  it('waits one pass for whoever knows, so it is one line and not two, and no longer', async () => {
    let answer: (() => Promise<boolean>) | undefined;
    const late = world(TWO, () => answer);
    const notices = late.start();
    expect((await notices.reconcile()).raised).toBe(0);
    answer = async () => true;
    expect((await notices.reconcile()).raised).toBe(1);
    expect(await late.context((await late.lines())[0])).toContain(STILL);

    const never = world(TWO, () => undefined);
    const alone = never.start();
    expect((await alone.reconcile()).raised).toBe(0);
    expect((await alone.reconcile()).raised).toBe(1);
    expect(await never.context((await never.lines())[0])).not.toContain(STILL);
  });

  it('is not said where no ferret can move by itself, and keeps to the lengths of a notice', () => {
    for (const rows of [[], [login('home', 'set')], [login('home', 'set'), login('work', 'set', 'codex')]])
      expect(jobsHoldWords(rows)).toBeUndefined();
    const words = jobsHoldWords([login('home', 'set'), login('work', 'set')]);
    expect(words?.subject.length).toBeLessThanOrEqual(50);
    expect(words?.why.length).toBeLessThanOrEqual(160);
  });
});
