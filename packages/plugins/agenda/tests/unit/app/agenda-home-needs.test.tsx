/**
 * AGENDA ON A COMPUTER'S FIRST PAGE (`home.needs`): one line per ferret that asks (its oldest ask is the why, "and 2 more"),
 * the machine's own waiting notices (never Warden's), each group cut at four with one line that opens the Agenda, and the
 * answer the panel gives the page: reading, nothing, some, many, failed.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { NeedsBoard, useNeedsTotal } from '@ferretry/app';
import { ensureDom, interact as act, type Mounted } from '@ferretry/app/testing';
import { createAgendaHomeNeedsPanel } from '../../../app/views/agenda-home-needs-panel.tsx';
import { HOME_NEEDS_CAP, homeNeedLines, homeNeedsAnswer } from '../../../app/lib/home-needs.ts';
import { askWorld, page, row } from '../../support/app/ask-world.ts';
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
      ['Ms-98', '2 questions. Pick a size', 'Answer'],
    ]);
  });

  it('cuts the ferrets at four and says how many more ask, with the way to the Agenda', () => {
    const rows = Array.from({ length: 6 }, (_, at) => row(at + 1, { from: `ferret-${String(at + 1)}` }));
    const lines = homeNeedLines(rows, ferret => ferret);
    expect(lines).toHaveLength(HOME_NEEDS_CAP + 1);
    expect(lines.at(-1)).toMatchObject({ title: '2 more ferrets ask you', act: 'Open Agenda', to: { kind: 'agenda' } });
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

describe('what the panel tells the page', () => {
  it('says nothing is known while only a held page is in hand, and failed when no live read came', () => {
    expect(homeNeedsAnswer({ held: true, failed: false, next: null }, 0)).toBeUndefined();
    expect(homeNeedsAnswer({ held: false, failed: false, next: undefined }, 0)).toBeUndefined();
    expect(homeNeedsAnswer({ held: false, failed: true, next: undefined }, 0)).toEqual({ failed: 'questions' });
    expect(homeNeedsAnswer({ held: true, failed: true, next: null }, 0)).toEqual({ failed: 'questions' });
    expect(homeNeedsAnswer({ held: false, failed: false, next: null }, 3)).toBe(3);
    // Nothing drawn and more pages: reading while the walk goes on, failed when it ended short, 0 only at the real end.
    expect(homeNeedsAnswer({ held: false, failed: false, next: 'p2' }, 0)).toBeUndefined();
    expect(homeNeedsAnswer({ held: false, failed: false, next: 'p2' }, 0, 'done')).toEqual({ failed: 'questions' });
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
    await click(view.root, { text: 'Open Agenda' });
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
    expect(homeNeedLines([notice], name, { loginsDraws: true })).toEqual([]);
    expect(homeNeedLines([notice], name, { loginsDraws: false }).map(line => line.title)).toEqual([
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
    expect(homeNeedLines([notice, reminder], name, { loginsDraws: true }).map(line => line.title)).toEqual([
      'claude-4 token ends in 3 days',
    ]);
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

  it('adds NO request when the list was already read, and asks once when nobody has', async () => {
    const readOnce = await draw([row(1, { from: 'ferret-1' })], undefined, async table => {
      await table.runtime.store.read(table.runtime.connection.daemonId, table.runtime.client, ME_QUERY);
    });
    expect(listRequests(readOnce.table)).toBe(1);
    expect(readOnce.titles()).toEqual(['Ms-98']);
    await mounted?.unmount();
    const unread = await draw([row(1, { from: 'ferret-1' })]);
    expect(listRequests(unread.table)).toBe(1);
    // It never asks for the ferret names itself, and a first page that draws a line walks no further.
    expect(unread.table.routes.filter(route => route === 'GET /v1/ferrets')).toHaveLength(0);
  });
});
