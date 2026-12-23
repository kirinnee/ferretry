/**
 * AGENDA ON A COMPUTER'S FIRST PAGE (`home.needs`): one line per ferret that asks (its oldest ask is the why, "and 2 more"),
 * the machine's own waiting notices (never Warden's), each group cut at four with one line that opens the Agenda, and the
 * answer the panel gives the page: reading, nothing, some, many, failed.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { NeedsBoard, useNeedsTotal } from '@ferretry/app';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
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
) => {
  const world = askWorld({ '': page(rows) });
  configure?.(world);
  const table = tableOf(world, DAEMON);
  table.ferrets = [
    { id: 'ferret-1', name: 'ms-98' },
    { id: 'ferret-2', name: 'zoe' },
  ];
  // The nav's Needs you panel reads the ferret names; this one only draws what it read.
  await table.runtime.names.read(table.runtime.client);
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
  it('adds NO request when the list was already read, and asks once when nobody has', async () => {
    const readOnce = await draw([row(1, { from: 'ferret-1' })], undefined, async table => {
      await table.runtime.store.read(table.runtime.connection.daemonId, table.runtime.client, ME_QUERY);
    });
    expect(listRequests(readOnce.table)).toBe(1);
    expect(readOnce.titles()).toEqual(['Ms-98']);
    await mounted?.unmount();
    const unread = await draw([row(1, { from: 'ferret-1' })]);
    expect(listRequests(unread.table)).toBe(1);
    // It never asks for the ferret names itself, and never walks further pages.
    expect(unread.table.routes.filter(route => route === 'GET /v1/ferrets')).toHaveLength(1);
  });
});
