/**
 * AGENDA ON A COMPUTER'S FIRST PAGE (`home.needs`): one line per ferret that asks (its oldest ask is the why, "and 2 more"),
 * the machine's own waiting notices (never Warden's), each group cut at four with one line that opens the Agenda, and the
 * answer the panel gives the page: reading, nothing, some, many, failed.
 */

import { afterEach, beforeEach, describe, expect, it, setSystemTime } from 'bun:test';
import { NeedsBoard, publishRequestCards, useNeeds, useNeedsTotal } from '@ferretry/app';
import { ensureDom, interact as act, type Mounted } from '@ferretry/app/testing';
import { createAgendaHomeNeedsPanel } from '../../../app/views/agenda-home-needs-panel.tsx';
import { HOME_NEEDS_CAP, homeNeedLines, homeNeedsAnswer } from '../../../app/lib/home-needs.ts';
import { askWorld, machineRow, page, row, sortedPages } from '../../support/app/ask-world.ts';
import {
  AGENDA_SCREENS,
  click,
  goTo,
  here,
  listRequests,
  mountShell,
  tableOf,
} from '../../support/app/agenda-mount.tsx';
import { ME_QUERY } from '../../../app/lib/ask-find.ts';
import { readWaiting } from '../../../app/lib/waiting-lists.ts';

ensureDom();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
let mounted: Mounted | null = null;
beforeEach(() => goTo('/'));
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const Total = () => {
  const { count, reading, failed } = useNeedsTotal();
  return <output data-total={`${String(count)}|${reading ? 'reading' : 'read'}|${failed.join(',')}`} />;
};

/** Asks' own place on the page, saying what a test wants it to say. */
const Cards = ({ said }: { readonly said: number | undefined }) => {
  useNeeds('asks.home-needs', said);
  return null;
};

const draw = async (
  rows: ReturnType<typeof row>[],
  configure?: (world: ReturnType<typeof askWorld>) => void,
  /** What another panel (the nav's Needs you) already did before this one drew. */
  before?: (table: ReturnType<typeof tableOf>) => Promise<void>,
  options: {
    /** Whether the names are known before the panel draws (they are, once Ferrets' list has handed them over). */
    readonly names?: boolean;
    /** The later pages the machine serves, by cursor. */
    readonly pages?: Record<string, ReturnType<typeof page>>;
    readonly firstNext?: string;
    /** What Asks' own place on the page says, when it is there. */
    readonly cards?: number | undefined;
  } = {},
) => {
  const world = askWorld({ '': page(rows, options.firstNext ?? null), ...options.pages });
  configure?.(world);
  const table = tableOf(world, DAEMON);
  table.ferrets = [
    { id: 'ferret-1', name: 'ms-98' },
    { id: 'ferret-2', name: 'zoe' },
  ];
  // Ferrets' own list is read once on the page and hands its titles over; this panel never reads the names itself.
  if (options.names !== false)
    table.runtime.names.learn(
      new Map([
        ['ferret-1', 'Ms-98'],
        ['ferret-2', 'Zoe'],
      ]),
    );
  await before?.(table);
  const Panel = createAgendaHomeNeedsPanel(table.runtime);
  mounted = await mountShell(
    <NeedsBoard>
      <Total />
      {'cards' in options ? <Cards said={options.cards} /> : null}
      <Panel />
    </NeedsBoard>,
    AGENDA_SCREENS,
  );
  const root = mounted.container;
  return {
    root,
    table,
    total: () => root.querySelector('[data-total]')?.getAttribute('data-total'),
    titles: () => [...root.querySelectorAll('.fy-need__title')].map(each => each.textContent),
    whys: () => [...root.querySelectorAll('.fy-need__why')].map(each => each.textContent),
  };
};

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1)
    await act(async () => void (await new Promise(resolve => setTimeout(resolve, 0))));
};

const name = (ferret: string): string => ({ 'ferret-1': 'Ms-98', 'ferret-2': 'Zoe' })[ferret] ?? ferret;

describe('the lines Agenda draws', () => {
  it('puts the machine’s questions before its notices, though a notice is newer', () => {
    const own = (n: number, over = {}) => row(n, { from: undefined, ...over });
    const lines = homeNeedLines(
      [
        own(1, { type: 'notice', title: 'Nothing to do here', at: '2026-12-09T12:00:00.000Z' }),
        own(2, { type: 'choice', title: 'Pick a disk', at: '2026-12-09T09:00:00.000Z' }),
        own(3, { type: 'choice', title: 'Pick a disk too', at: '2026-12-09T09:00:00.000Z' }),
      ],
      name,
    );
    expect(lines.map(line => line.title)).toEqual(['Pick a disk', 'Pick a disk too', 'Nothing to do here']);
  });

  it('draws a notice of the machine only while it waits for a Got it: told, older and seen ones are under Updates and Done', () => {
    const own = (n: number, noticeAs: 'counts' | 'told' | 'seen' | 'old') =>
      row(n, { from: undefined, type: 'notice', noticeAs, title: noticeAs });
    const lines = homeNeedLines([own(1, 'counts'), own(2, 'told'), own(3, 'seen'), own(4, 'old')], name);
    expect(lines.map(line => [line.title, line.tone])).toEqual([['counts', 'accent']]);
  });

  it('has Look, not Answer, for a ferret that only told something', () => {
    const lines = homeNeedLines([row(1, { type: 'notice', noticeAs: 'counts', title: 'It is live' })], name);
    expect(lines.map(line => [line.why, line.act])).toEqual([['It is live', 'Look']]);
  });

  it('is one line per ferret, naming its oldest ask and how many more', () => {
    const lines = homeNeedLines(
      [
        row(1, { title: 'Pick a colour', from: 'ferret-1', at: '2026-12-09T10:05:00.000Z' }),
        row(2, { title: 'Pick a size', from: 'ferret-1', at: '2026-12-09T10:01:00.000Z' }),
        row(3, { title: 'Approve it', from: 'ferret-2', type: 'permission', at: '2026-12-09T10:30:00.000Z' }),
        row(4, { title: 'Build runs', from: 'ferret-1', waiting: 'ferret' }),
      ],
      name,
    );
    expect(lines.map(line => [line.title, line.why, line.act])).toEqual([
      ['Zoe', 'Approve it', 'Answer'],
      ['Ms-98', '2 waiting. Pick a size', 'Answer'],
    ]);
  });

  it('cuts the ferrets at four and says how many more ask, with the way to the Agenda', () => {
    const rows = Array.from({ length: 6 }, (_, at) => row(at + 1, { from: `ferret-${String(at + 1)}` }));
    const lines = homeNeedLines(rows, ferret => ferret);
    expect(lines).toHaveLength(HOME_NEEDS_CAP + 1);
    expect(lines.at(-1)).toMatchObject({ title: '2 more ferrets ask you', act: 'Open Inbox', to: { kind: 'agenda' } });
  });

  it('says "1 more ferret asks you" for a single one over the cap', () => {
    const rows = Array.from({ length: 5 }, (_, at) => row(at + 1, { from: `ferret-${String(at + 1)}` }));
    expect(homeNeedLines(rows, ferret => ferret).at(-1)?.title).toBe('1 more ferret asks you');
  });

  it('says "1 more notice waits for you" for a single one over the cap', () => {
    const own = (n: number) => row(n, { from: undefined, type: 'notice' });
    expect(homeNeedLines([1, 2, 3, 4, 5].map(own), name).at(-1)?.title).toBe('1 more notice waits for you');
  });

  it('gives no exact number, and never ends in silence, when more pages wait behind the rows', () => {
    const last = (rows: Parameters<typeof homeNeedLines>[0]) =>
      homeNeedLines(rows, name, { loginsDraws: false, wardenDraws: true, cut: true }).at(-1)?.title;
    const ferret = (n: number) => row(n, { from: `ferret-${String(n)}` });
    const notice = (n: number) => row(n, { from: undefined, type: 'notice' });
    expect(last([1, 2, 3, 4, 5].map(ferret))).toBe('1+ more ferrets ask you');
    expect(last([1, 2, 3, 4, 5].map(notice))).toBe('1+ more notices wait for you');
    expect(last([ferret(1)])).toBe('More waits in the Inbox');
    // Nothing drawn: the panel looks further by itself before anyone says anything.
    expect(last([])).toBeUndefined();
  });

  it('draws the machine’s own notices, never Warden’s, cut on the same cap', () => {
    const own = (n: number, over = {}) => row(n, { from: undefined, type: 'notice', ...over });
    const lines = homeNeedLines(
      [
        own(1, { title: 'Disk is filling', summary: 'Only 2 GB left.', at: '2026-12-09T11:00:00.000Z' }),
        own(2, { title: 'Warden checked', raiser: 'warden' }),
        ...[3, 4, 5, 6, 7].map(n => own(n)),
      ],
      name,
    );
    expect(lines.map(line => line.title)).toContain('Disk is filling');
    expect(lines.map(line => line.title)).not.toContain('Warden checked');
    expect(lines.at(-1)?.title).toBe('2 more notices wait for you');
    expect(lines.find(line => line.title === 'Disk is filling')).toMatchObject({ why: 'Only 2 GB left.', act: 'Look' });
  });
});

describe('Warden’s notices about a ferret', () => {
  const stopped = (n: number, ferret: string) =>
    row(n, {
      title: `${name(ferret)} is not restarted any more`,
      from: undefined,
      type: 'notice',
      raiser: 'warden',
      about: { kind: 'ferret', ref: ferret },
    });

  it('are Warden’s to draw, and drawn here only when Warden cannot', () => {
    const rows = [stopped(1, 'ferret-1'), stopped(2, 'ferret-2')];
    expect(homeNeedLines(rows, name, { loginsDraws: true, wardenDraws: true })).toEqual([]);
    expect(homeNeedLines(rows, name, { loginsDraws: true, wardenDraws: false })).toHaveLength(2);
  });
});

describe('a ferret’s sign-in that waits for the person', () => {
  const signIn = (n: number, over = {}) =>
    row(n, {
      title: 'Approve a sign-in on your phone',
      from: 'ferret-1',
      type: 'notice',
      raiser: 'accounts',
      about: { kind: 'ferret', ref: 'ferret-1' },
      ...over,
    });

  /** The small agenda a one-off request is raised with: the same raiser and title, from no ferret. */
  const small = (n: number, over = {}) =>
    row(n, {
      title: 'GitHub sign-in',
      from: undefined,
      type: 'agenda',
      raiser: 'accounts',
      about: { kind: 'machine' },
      ...over,
    });

  it('is one line each, with the way to it, though it was raised as a notice', async () => {
    const view = await draw([signIn(1), signIn(2, { title: 'GitHub sign-in' })]);
    await settle();
    expect(view.titles()).toHaveLength(2);
    expect(view.total()).toBe('2|read|');
    expect(homeNeedLines([signIn(1)], name)[0]).toMatchObject({
      act: 'Look',
      to: { kind: 'ask', ferret: 'ferret-1', ask: 'A1' },
    });
  });

  it('is one line though the request also has its own small agenda that needs an answer', () => {
    expect(homeNeedLines([signIn(1, { title: 'GitHub sign-in' }), small(2)], name).map(line => line.key)).toEqual([
      'sign-in:A1',
    ]);
    // A code to type is an ask no ferret raised: the ask is the line, its small agenda is not a second one.
    const typed = [
      row(3, { title: 'Type the code', from: undefined, type: 'input', raiser: 'vault', about: { kind: 'machine' } }),
      small(4, { title: 'Type the code', raiser: 'vault' }),
    ];
    expect(homeNeedLines(typed, name).map(line => line.key)).toEqual(['machine:A3']);
  });

  it('opens that very item on the machine’s own board for a Look on an item of the machine itself', () => {
    const own = row(3, {
      title: 'Type the code',
      from: undefined,
      type: 'input',
      raiser: 'vault',
      about: { kind: 'machine' },
    });
    expect(homeNeedLines([own], name)[0]).toMatchObject({
      key: 'machine:A3',
      act: 'Look',
      to: { kind: 'ask', ferret: 'machine-agenda', ask: 'A3' },
    });
    // A sign-in that names no ferret opens its own item too, not the list.
    expect(homeNeedLines([signIn(4, { from: undefined, about: { kind: 'machine' } })], name)[0]).toMatchObject({
      key: 'sign-in:A4',
      to: { kind: 'ask', ferret: 'machine-agenda', ask: 'A4' },
    });
  });

  it('is still said after the notice was put away while the code waits, by its small agenda', () => {
    expect(homeNeedLines([small(2)], name).map(line => [line.key, line.title])).toEqual([
      ['machine:A2', 'GitHub sign-in'],
    ]);
    // Another sign-in under the same words explains only its own agenda.
    const two = homeNeedLines([signIn(1, { title: 'GitHub sign-in' }), small(2), small(3)], name);
    expect(two).toHaveLength(2);
    // A request that is no line here (a ferret's plain notice) explains nothing either, nor does one that ended.
    const plain = [signIn(1, { title: 'GitHub sign-in', raiser: 'board' }), small(2, { raiser: 'board' })];
    expect(homeNeedLines(plain, name).map(line => line.key)).toEqual(['machine:A2']);
    expect(homeNeedLines([signIn(1, { title: 'GitHub sign-in', state: 'dismissed' }), small(2)], name)).toHaveLength(1);
  });

  it('is said once when no ferret raised it, and a plain notice of a ferret still is not a line', () => {
    expect(homeNeedLines([signIn(1, { from: undefined })], name)).toHaveLength(1);
    expect(homeNeedLines([signIn(1, { raiser: undefined })], name)).toEqual([]);
  });
});

describe('what the panel tells the page', () => {
  it('says nothing is known while only a held page is in hand, and failed when no live read came', () => {
    expect(homeNeedsAnswer({ held: true, failed: false, next: null }, 0)).toBeUndefined();
    expect(homeNeedsAnswer({ held: false, failed: false, next: undefined }, 0)).toBeUndefined();
    expect(homeNeedsAnswer({ held: false, failed: true, next: undefined }, 0)).toEqual({
      failed: 'questions',
      drawn: 0,
    });
    expect(homeNeedsAnswer({ held: true, failed: true, next: null }, 0)).toEqual({ failed: 'questions', drawn: 0 });
    // A read that failed AFTER a good one (a change was heard and its read failed) is never a plain 0: the lines stand, the word is failed.
    expect(homeNeedsAnswer({ held: false, failed: true, next: null }, 0)).toEqual({ failed: 'questions', drawn: 0 });
    expect(homeNeedsAnswer({ held: false, failed: true, next: null }, 2)).toEqual({ failed: 'questions', drawn: 2 });
    // Lines kept while the list is read again from page one are an old answer.
    expect(homeNeedsAnswer({ held: false, failed: false, next: 'p2' }, 1, 'running')).toEqual({
      reading: true,
      drawn: 1,
    });
    expect(homeNeedsAnswer({ held: false, failed: false, next: 'p2' }, 0, 'running')).toBeUndefined();
    expect(homeNeedsAnswer({ held: false, failed: false, next: null }, 3)).toBe(3);
    // Nothing drawn and more pages: reading while the walk goes on, failed when it ended short, 0 only at the real end.
    expect(homeNeedsAnswer({ held: false, failed: false, next: 'p2' }, 0)).toBeUndefined();
    expect(homeNeedsAnswer({ held: false, failed: false, next: 'p2' }, 0, 'done')).toEqual({
      failed: 'questions',
      drawn: 0,
    });
    expect(homeNeedsAnswer({ held: false, failed: false, next: 'p2' }, 2, 'done')).toBe(2);
    expect(homeNeedsAnswer({ held: false, failed: false, next: null }, 0, 'done')).toBe(0);
  });
});

describe('the panel', () => {
  it('draws nothing and says 0 when nothing waits', async () => {
    const view = await draw([row(1, { from: 'ferret-1', waiting: 'ferret' })]);
    expect(view.titles()).toEqual([]);
    expect(view.total()).toBe('0|read|');
  });

  it('draws a line for a ferret that asks, counts it, and its button opens that ask', async () => {
    const view = await draw([row(1, { title: 'Pick a colour', from: 'ferret-1' })]);
    expect(view.titles()).toEqual(['Ms-98']);
    expect(view.whys()).toEqual(['Pick a colour']);
    expect(view.total()).toBe('1|read|');
    await click(view.root, { text: 'Answer' });
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-1/A1`);
  });

  it('counts the lines it drew when many ferrets ask, including the line that opens the rest', async () => {
    const view = await draw(Array.from({ length: 6 }, (_, at) => row(at + 1, { from: `ferret-${String(at + 1)}` })));
    expect(view.titles()).toHaveLength(HOME_NEEDS_CAP + 1);
    expect(view.total()).toBe(`${String(HOME_NEEDS_CAP + 1)}|read|`);
    await click(view.root, { text: 'Open Inbox' });
    expect(here()).toBe(`/d/${DAEMON}/agenda`);
  });

  it('is still reading while the machine has not answered, and says failed when it refuses', async () => {
    const reading = await draw([row(1)], world => {
      world.daemon.hang = true;
    });
    expect(reading.total()).toBe('0|reading|');
    expect(reading.titles()).toEqual([]);
    await mounted?.unmount();
    const failed = await draw([row(1)], world => {
      world.daemon.refuse = 500;
    });
    expect(failed.total()).toBe('0|read|questions');
  });
  it('names a ferret by what the list calls it, and "A ferret asks you" until it has: never the raw id', async () => {
    const id = 'mxzjpc0z-3c708977';
    const unnamed = await draw([row(1, { title: 'Pick a colour', from: id })], undefined, undefined, { names: false });
    expect(unnamed.titles()).toEqual(['A ferret asks you']);
    expect(unnamed.root.textContent).not.toContain('Mxzjpc0z');
    // It read no names of its own to find out.
    expect(unnamed.table.routes.filter(route => route === 'GET /v1/ferrets')).toHaveLength(0);
    await act(async () => unnamed.table.runtime.names.learn(new Map([[id, 'Fix the login redirect loop']])));
    expect(unnamed.titles()).toEqual(['Fix the login redirect loop']);
  });

  it('leaves out the Logins notice only where Logins draws its own line (and keeps it where it cannot)', () => {
    const notice = row(1, {
      title: 'claude-4 needs signing in again',
      from: undefined,
      type: 'notice',
      raiser: 'logins',
      urgency: 2,
    });
    expect(homeNeedLines([notice], name, { loginsDraws: true, wardenDraws: true })).toEqual([]);
    expect(homeNeedLines([notice], name, { loginsDraws: false, wardenDraws: true }).map(line => line.title)).toEqual([
      'claude-4 needs signing in again',
    ]);
    // A reminder is nobody else's line, so it stays wherever Logins draws.
    const reminder = row(2, {
      title: 'claude-4 token ends in 3 days',
      from: undefined,
      type: 'notice',
      raiser: 'logins',
      urgency: 1,
    });
    expect(
      homeNeedLines([notice, reminder], name, { loginsDraws: true, wardenDraws: true }).map(line => line.title),
    ).toEqual(['claude-4 token ends in 3 days']);
    // The default is to keep what nobody else says.
    expect(homeNeedLines([notice], name)).toHaveLength(1);
  });

  it('keeps the Logins notice on a page where Logins has no panel', async () => {
    const view = await draw([
      row(1, { title: 'claude-4 needs signing in again', from: undefined, type: 'notice', raiser: 'logins' }),
    ]);
    expect(view.titles()).toEqual(['claude-4 needs signing in again']);
  });

  it('is not an all-clear while a page behind holds an older question: it walks on and draws it', async () => {
    const noise = Array.from({ length: 25 }, (_, at) => row(at + 1, { from: 'ferret-1', waiting: 'ferret' }));
    const view = await draw(noise, undefined, undefined, {
      firstNext: 'p2',
      pages: { p2: page([row(90, { title: 'Pick a size', from: 'ferret-2' })]) },
    });
    await settle();
    expect(view.titles()).toEqual(['Zoe']);
    expect(view.total()).toBe('1|read|');
  });

  it('says it could not tell (never 0) when the walk ends with pages still unread', async () => {
    const noise = (from: number) =>
      Array.from({ length: 3 }, (_, at) => row(from + at, { from: 'ferret-1', waiting: 'ferret' }));
    const view = await draw(noise(1), undefined, undefined, {
      firstNext: 'p2',
      pages: Object.fromEntries(
        Array.from({ length: 20 }, (_, at) => [`p${String(at + 2)}`, page(noise(10 * at), `p${String(at + 3)}`)]),
      ),
    });
    await settle();
    expect(view.titles()).toEqual([]);
    expect(view.total()).toBe('0|read|questions');
  });

  it('adds NO call when the two lists were already read, and asks once for each when nobody has', async () => {
    const readOnce = await draw([row(1, { from: 'ferret-1' })], undefined, async table => {
      await readWaiting(table.runtime.store, table.runtime.connection.daemonId, table.runtime.client);
    });
    expect(listRequests(readOnce.table)).toBe(2);
    expect(readOnce.titles()).toEqual(['Ms-98']);
    await mounted?.unmount();
    const unread = await draw([row(1, { from: 'ferret-1' })]);
    expect(listRequests(unread.table)).toBe(2);
    // It never asks for the ferret names itself, and a first page that draws a line walks no further.
    expect(unread.table.routes.filter(route => route === 'GET /v1/ferrets')).toHaveLength(0);
  });
});

describe('a Request nobody else on the page says (the machine keeps Requests in a list of their own)', () => {
  const COMMAND = machineRow(1, 'conversation', 'conversation.prompt:p:permission:ferret-1:x', {
    type: 'permission',
    title: 'Run the watering script',
    from: 'ferret-1',
    about: { kind: 'ferret', ref: 'ferret-1' },
  });
  const PAID = machineRow(2, 'create', 'create-spend:x', {
    type: 'permission',
    title: 'Make one picture for 4 cents?',
    from: 'ferret-2',
    about: { kind: 'ferret', ref: 'ferret-2' },
  });
  const MOVE = machineRow(3, 'warden', 'f.ferret-2.warden-auto-move:x', {
    type: 'permission',
    title: 'Move Zoe to Claude 2?',
    from: undefined,
    about: { kind: 'ferret', ref: 'ferret-2' },
  });
  const SIGNED_OUT = machineRow(4, 'git-accounts', 'git-accounts.signed-out:x', {
    type: 'notice',
    title: 'GitHub @garden needs signing in',
    from: undefined,
  });
  const PASSWORD = machineRow(5, 'vault', 'vault.input:x', {
    type: 'input',
    title: 'Type the garden password',
    from: 'ferret-1',
    about: { kind: 'ferret', ref: 'ferret-1' },
  });
  type Rows = ReturnType<typeof row>[];
  const drawn = async (rows: Rows, options: Parameters<typeof draw>[3] = {}) =>
    await draw(
      [],
      world => {
        world.daemon.pagesFor = sortedPages(() => rows);
      },
      undefined,
      options,
    );
  afterEach(() => publishRequestCards(DAEMON, []));

  it.each([
    ['a command to allow', COMMAND, 'Ms-98', '/agenda/ferret-1/A1'],
    ['a paid call', PAID, 'Zoe', '/agenda/ferret-2/A2'],
    ['a move the Warden proposes', MOVE, 'Move Zoe to Claude 2?', '/agenda/ferret-2/A3'],
  ])('%s is a line with its Answer, so the page is no all-clear', async (_what, request, title, path) => {
    expect(request.request).toBe('own');
    const view = await drawn([request], { cards: 0 });
    expect(view.titles()).toEqual([title]);
    expect(view.total()).toBe('1|read|');
    await click(view.root, { text: 'Answer' });
    expect(here()).toBe(`/d/${DAEMON}${path}`);
  });

  it('a GitHub account that is signed out is a line too: its own place is silent while the Agenda is on', async () => {
    const view = await drawn([SIGNED_OUT], { cards: 0 });
    expect(view.titles()).toEqual(['GitHub @garden needs signing in']);
  });

  it('a password to type has a card, so it is said once, by Asks: with an item of the same ferret only the item is here', async () => {
    publishRequestCards(DAEMON, ['A5']);
    const alone = await drawn([PASSWORD], { cards: 1 });
    expect(alone.titles()).toEqual([]);
    expect(alone.total()).toBe('1|read|');
    await mounted?.unmount();
    const both = await drawn([PASSWORD, row(6, { title: 'Pick a colour', from: 'ferret-1' })], { cards: 1 });
    expect(both.titles()).toEqual(['Ms-98']);
    expect(both.whys()).toEqual(['Pick a colour']);
  });

  it('waits for Asks to say which have a card: no line that would go again, and no all-clear', async () => {
    const view = await drawn([PASSWORD], { cards: undefined });
    expect(view.titles()).toEqual([]);
    expect(view.total()).toBe('0|reading|');
  });

  it('is no all-clear while one of the two lists is not read, and says so when one failed', async () => {
    const open = async (requests: 'hang' | 'refuse', rows: Rows) =>
      await draw([], world => {
        const lists = sortedPages(() => rows);
        const client = world.client.bind(world);
        world.daemon.pagesFor = query => {
          if (query.requests === 'only' && requests === 'refuse')
            throw Object.assign(new Error('refused'), { status: 500, code: 'refused' });
          return lists(query);
        };
        if (requests === 'hang')
          (world as { client: typeof world.client }).client = () => {
            const made = client();
            const conditional = made.conditional as (...args: unknown[]) => Promise<unknown>;
            return {
              ...made,
              conditional: (async (...args: unknown[]) =>
                (args[2] as { query?: Record<string, string> } | undefined)?.query?.requests === 'only'
                  ? await new Promise(() => undefined)
                  : await conditional(...args)) as typeof made.conditional,
            };
          };
      });
    expect((await open('hang', [])).total()).toBe('0|reading|');
    await mounted?.unmount();
    const item = await open('hang', [row(6, { title: 'Pick a colour', from: 'ferret-1' })]);
    expect([item.titles(), item.total()]).toEqual([['Ms-98'], '1|reading|']);
    await mounted?.unmount();
    expect((await open('refuse', [])).total()).toBe('0|read|questions');
  });
});

describe('what Warden draws and what it does not (round 4)', () => {
  const warden = (n: number, over: Record<string, unknown>) =>
    row(n, { from: undefined, raiser: 'warden', raisedBy: 'daemon', ...over });

  it('leaves out Warden’s machine-own notices and tasks (Warden draws them) but draws its approval about a ferret, with Answer', () => {
    const lines = homeNeedLines(
      [
        warden(1, { title: 'Disk is nearly full', type: 'task', about: { kind: 'machine' } }),
        warden(2, { title: 'Held action', type: 'notice', about: { kind: 'machine' } }),
        warden(3, { title: 'Move Zoe to Claude 2?', type: 'permission', about: { kind: 'ferret', ref: 'ferret-2' } }),
      ],
      name,
      { loginsDraws: true, wardenDraws: true },
    );
    expect(lines.map(line => [line.title, line.act, line.to])).toEqual([
      ['Move Zoe to Claude 2?', 'Answer', { kind: 'ask', ferret: 'ferret-2', ask: 'A3' }],
    ]);
  });

  it('opens the agenda for an approval that is not about a ferret: a card is no ferret', () => {
    const lines = homeNeedLines(
      [warden(1, { title: 'Close this card?', type: 'permission', about: { kind: 'task', ref: 'F12' } })],
      name,
    );
    expect(lines.map(line => [line.title, line.to])).toEqual([['Close this card?', { kind: 'agenda' }]]);
  });

  it('says "1 more approval waits for you" for a single one over the cap', () => {
    const lines = homeNeedLines(
      Array.from({ length: 5 }, (_, at) =>
        warden(at + 1, {
          title: `Move ${String(at)}?`,
          type: 'permission',
          about: { kind: 'ferret', ref: 'ferret-1' },
        }),
      ),
      name,
    );
    expect(lines.at(-1)?.title).toBe('1 more approval waits for you');
  });

  it('cuts the approvals at four and says how many more wait', () => {
    const lines = homeNeedLines(
      Array.from({ length: 6 }, (_, at) =>
        warden(at + 1, {
          title: `Move ${String(at)}?`,
          type: 'permission',
          about: { kind: 'ferret', ref: 'ferret-1' },
        }),
      ),
      name,
    );
    expect(lines).toHaveLength(HOME_NEEDS_CAP + 1);
    expect(lines.at(-1)).toMatchObject({ title: '2 more approvals wait for you', act: 'Open Inbox' });
  });

  it('counts an approval of Warden’s on the page, and answers it from the line', async () => {
    const view = await draw([
      warden(1, { title: 'Move Zoe to Claude 2?', type: 'permission', about: { kind: 'ferret', ref: 'ferret-2' } }),
    ]);
    expect(view.titles()).toEqual(['Move Zoe to Claude 2?']);
    expect(view.total()).toBe('1|read|');
    await click(view.root, { text: 'Answer' });
    expect(here()).toBe(`/d/${DAEMON}/agenda/ferret-2/A1`);
  });
});

describe('a read that failed or never came is not an all-clear (round 4)', () => {
  const refreshed = async (view: Awaited<ReturnType<typeof draw>>): Promise<void> => {
    await act(
      async () =>
        void (await view.table.runtime.store.refresh(
          view.table.runtime.connection.daemonId,
          view.table.runtime.client,
        )),
    );
    await settle();
  };

  it('a change was heard and the read of it failed: the word is failed, never 0', async () => {
    let world!: ReturnType<typeof askWorld>;
    const view = await draw([], w => {
      world = w;
    });
    expect(view.total()).toBe('0|read|');
    world.daemon.pages[''] = page([row(1, { from: 'ferret-1' })]);
    world.daemon.refuse = 500;
    await refreshed(view);
    expect(view.total()).toBe('0|read|questions');
  });

  it('the first read failed and the computer is back: the list is read again, and the line comes', async () => {
    let world!: ReturnType<typeof askWorld>;
    const view = await draw([row(1, { from: 'ferret-1', title: 'Pick' })], w => {
      world = w;
      w.daemon.refuse = 500;
    });
    expect(view.total()).toBe('0|read|questions');
    world.daemon.refuse = undefined;
    await refreshed(view);
    expect(view.titles()).toEqual(['Ms-98']);
    expect(view.total()).toBe('1|read|');
  });

  it('a question found on page two stays while the list is read again from page one (same cursor), then is found again', async () => {
    const noise = Array.from({ length: 25 }, (_, at) => row(at + 1, { from: 'ferret-1', waiting: 'ferret' }));
    let world!: ReturnType<typeof askWorld>;
    const view = await draw(
      noise,
      w => {
        world = w;
      },
      undefined,
      { firstNext: 'p2', pages: { p2: page([row(90, { title: 'Pick a size', from: 'ferret-2' })]) } },
    );
    await settle();
    expect(view.titles()).toEqual(['Zoe']);
    expect(view.total()).toBe('1|read|');
    // Any row of page one changes, its cursor does not: the needs-you hook and the badge read page one again.
    world.daemon.pages[''] = page(
      [{ ...(noise[0] as (typeof noise)[number]), title: 'reworded' }, ...noise.slice(1)],
      'p2',
    );
    await act(
      async () =>
        void (await view.table.runtime.store.read(
          view.table.runtime.connection.daemonId,
          view.table.runtime.client,
          ME_QUERY,
        )),
    );
    // While it is walked again the line stands, as an old answer: not final, and never gone.
    expect(view.titles()).toEqual(['Zoe']);
    await settle();
    expect(view.titles()).toEqual(['Zoe']);
    expect(view.total()).toBe('1|read|');
  });
});

describe('an answer kept from an earlier visit is not "now" (round 4)', () => {
  it('lines stand and the head hears reading until the read of this visit is in', async () => {
    const start = Date.now();
    let world!: ReturnType<typeof askWorld>;
    const view = await draw(
      [row(1, { title: 'Pick a colour', from: 'ferret-1' })],
      w => {
        world = w;
      },
      async table => {
        // The store read it an hour ago, and the machine does not answer this time.
        await table.runtime.store.read(table.runtime.connection.daemonId, table.runtime.client, ME_QUERY);
        setSystemTime(new Date(start + 60 * 60_000));
        world.daemon.hang = true;
      },
    );
    try {
      expect(view.titles()).toEqual(['Ms-98']);
      expect(view.total()).toBe('1|reading|');
    } finally {
      setSystemTime();
    }
  });

  it('a read within a few seconds counts as now: no second read, a plain number', async () => {
    const view = await draw([row(1, { title: 'Pick a colour', from: 'ferret-1' })], undefined, async table => {
      await readWaiting(table.runtime.store, table.runtime.connection.daemonId, table.runtime.client);
    });
    expect(view.total()).toBe('1|read|');
    expect(listRequests(view.table)).toBe(2);
  });

  it('says so in the answer: a number from an old read is reading with its lines', () => {
    const list = { held: false, failed: false, next: null };
    expect(homeNeedsAnswer(list, 2, 'idle', true)).toBe(2);
    expect(homeNeedsAnswer(list, 2, 'idle', false)).toEqual({ reading: true, drawn: 2 });
    expect(homeNeedsAnswer(list, 0, 'idle', false)).toEqual({ reading: true, drawn: 0 });
  });
});
