/**
 * AN AGENDA ITEM ANSWERED ON ANOTHER DEVICE WHILE THIS ONE WAS OFFLINE shows the truth when the connection is back: the page was open, the
 * machine said "the asks changed" and this device never heard it, then the item was answered elsewhere. Made-up content.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { AGENDA_QUERY } from '../../../../app/lib/ask-find.ts';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { createAgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { askWorld, full, page, row } from '../../../support/app/ask-world.ts';
import { mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

// Two questions: one alone is answered by the press and keeps nothing half-filled.
const FIELDS = [
  { id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
  { id: 'note', type: 'text', label: 'Anything else?' },
];
const agendaOf = (state: 'open' | 'answered') => ({
  id: 'A9',
  etag: state === 'open' ? 'etag-1' : 'etag-2',
  state,
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: 'Night settings',
    topic: 'A7',
    premise: 'The night job needs your settings.',
    context: '',
    whereWeAre: 'Waiting for the form.',
    links: { tasks: [], artifacts: [] },
    rounds: [{ action: { type: 'form', fields: FIELDS } }],
  },
  action: { type: 'form', fields: FIELDS },
});
const askRow = (state: 'open' | 'answered') => row(9, { type: 'agenda', state, title: 'Night settings' });

const setup = (inList: boolean) => {
  const world = askWorld(inList ? { '': page([askRow('open')]) } : { '': page([]) });
  world.daemon.asks.A9 = full(9, {
    type: 'agenda',
    from: undefined,
    about: { kind: 'machine' },
    raiser: 'board',
    title: 'Night settings',
  });
  world.daemon.agendas.A9 = agendaOf('open');
  return tableOf(world);
};
const answeredElsewhere = (table: ReturnType<typeof tableOf>, bumpVersion: boolean): void => {
  const { daemon } = table.world;
  daemon.asks.A9 = full(9, {
    type: 'agenda',
    state: 'answered',
    from: undefined,
    about: { kind: 'machine' },
    raiser: 'board',
    title: 'Night settings',
    version: bumpVersion ? 2 : 1,
  });
  daemon.agendas.A9 = agendaOf('answered');
  daemon.pages = { '': page([]) };
};
/** What the runtime scheduled for later (the coalesced "back" and the list's trailing reads): run by hand, no real wait. */
const timers: (() => void)[] = [];
const afterTheReturn = async (): Promise<void> => {
  for (const run of timers.splice(0)) run();
  await spin(30);
};
const reads = (table: ReturnType<typeof tableOf>, since: number): { ask: number; round: number } => {
  const routes = table.world.daemon.asked.slice(since).map(each => each.route);
  return {
    ask: routes.filter(route => route === 'GET /v1/agenda/asks/:ask').length,
    round: routes.filter(route => route === 'GET /v1/agendas/:id').length,
  };
};

/** The same machine with an event stream that can go away and come back, as the shell's feed does; `live`: it is open from the start. */
const withFeed = (table: ReturnType<typeof tableOf>, live = true) => {
  const listeners = new Set<(on: boolean) => void>();
  Object.assign(table.runtime.client, {
    feed: {
      isLive: () => live,
      subscribeLive: (listener: (on: boolean) => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
  });
  const runtime = createAgendaRuntime(table.runtime.client as never, table.store, table.answers, {
    now: () => Date.now(),
    schedule: run => {
      let live = true;
      timers.push(() => live && run());
      return () => {
        live = false;
      };
    },
  });
  const go = (on: boolean): void => {
    live = on;
    for (const listener of [...listeners]) listener(on);
  };
  return { runtime, go };
};
const open = async (runtime: ReturnType<typeof tableOf>['runtime']): Promise<HTMLElement> => {
  mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={runtime} />);
  await spin();
  return mounted.container;
};
const offersTheForm = (root: ParentNode): boolean => root.querySelector('[data-form-send]') !== null;

describe('an agenda item answered elsewhere while this device was offline', () => {
  it('baseline: the event path closes the page (the machine said it live)', async () => {
    const table = setup(true);
    const root = await open(table.runtime);
    expect(offersTheForm(root), root.textContent ?? '').toBe(true);
    answeredElsewhere(table, true);
    table.world.changed();
    await spin(20);
    expect(offersTheForm(root), root.textContent ?? '').toBe(false);
  });

  for (const bump of [true, false]) {
    it(`the list hears it (the row leaves it) and the page that stays open follows (the ask's version moves: ${bump})`, async () => {
      const table = setup(true);
      const daemon = table.runtime.connection.daemonId;
      await table.store.read(daemon, table.runtime.client, AGENDA_QUERY);
      const root = await open(table.runtime);
      expect(offersTheForm(root)).toBe(true);
      answeredElsewhere(table, bump);
      await table.store.refresh(daemon, table.runtime.client, true);
      await spin(30);
      expect(table.store.list(daemon, AGENDA_QUERY).rows.some(each => each.id === 'A9')).toBe(false);
      expect(offersTheForm(root), root.textContent?.slice(0, 120) ?? '').toBe(false);
    });

    it(`the event was missed, the connection is back: the page reads again and says so (the ask's version moves: ${bump})`, async () => {
      const table = setup(false);
      const { runtime, go } = withFeed(table);
      const root = await open(runtime);
      expect(offersTheForm(root)).toBe(true);
      go(false);
      answeredElsewhere(table, bump);
      go(true);
      await afterTheReturn();
      expect(offersTheForm(root), root.textContent?.slice(0, 120) ?? '').toBe(false);
    });
  }

  it('back online with nothing changed: a half-filled form stays as it was', async () => {
    const table = setup(false);
    const { runtime, go } = withFeed(table);
    const root = await open(runtime);
    const row = [
      ...(root.querySelector('[data-form-field="region"]') as HTMLElement).querySelectorAll<HTMLElement>(
        'label, button',
      ),
    ].find(each => each.textContent?.includes('EU'));
    await interact(() => (row?.querySelector<HTMLInputElement>('input') ?? row)?.click());
    await spin();
    expect(root.querySelector('[data-form-count]')?.textContent).toContain('1 of 2 answered');
    go(false);
    go(true);
    await afterTheReturn();
    expect(offersTheForm(root)).toBe(true);
    expect(root.querySelector('[data-form-count]')?.textContent).toContain('1 of 2 answered');
  });

  it('one return after a long absence is ONE read of the ask and ONE of its round', async () => {
    const table = setup(false);
    const { runtime, go } = withFeed(table);
    await open(runtime);
    go(false);
    const since = table.world.daemon.asked.length;
    go(true);
    await afterTheReturn();
    expect(reads(table, since)).toEqual({ ask: 1, round: 1 });
  });

  it('two quick drops in a row do not start a pile of reads: still one of each', async () => {
    const table = setup(false);
    const { runtime, go } = withFeed(table);
    await open(runtime);
    const since = table.world.daemon.asked.length;
    go(false);
    go(true);
    go(false);
    go(true);
    go(false);
    go(true);
    await afterTheReturn();
    expect(reads(table, since)).toEqual({ ask: 1, round: 1 });
  });
});

describe('an event stream that opens for the first time after the page was read', () => {
  /** What the page asks once the stream is open: for the first time, or again after a cut. */
  const opening = async (first: boolean, bump: boolean): Promise<ReturnType<typeof reads>> => {
    const table = setup(false);
    const { runtime, go } = withFeed(table, !first);
    const root = await open(runtime);
    expect(offersTheForm(root)).toBe(true);
    if (!first) go(false);
    answeredElsewhere(table, bump);
    const since = table.world.daemon.asked.length;
    go(true);
    await afterTheReturn();
    expect(offersTheForm(root), root.textContent?.slice(0, 120) ?? '').toBe(false);
    await mounted?.unmount();
    mounted = null;
    return reads(table, since);
  };
  for (const bump of [true, false])
    it(`what changed in between is read, with as many reads as a return takes (the ask's version moves: ${bump})`, async () => {
      const first = await opening(true, bump);
      expect(first.ask).toBe(1);
      expect(first).toEqual(await opening(false, bump));
    });

  it('a page opened while it is open reads nothing more for that', async () => {
    const table = setup(false);
    const { runtime, go } = withFeed(table, false);
    go(true);
    await afterTheReturn();
    await open(runtime);
    const since = table.world.daemon.asked.length;
    await afterTheReturn();
    expect(reads(table, since)).toEqual({ ask: 0, round: 0 });
  });
});

describe('a read of the ask that fails after the return', () => {
  const OPTIONS = [
    { id: 'o1', label: 'Oak' },
    { id: 'o2', label: 'Elm' },
  ];
  const choiceAgenda = (state: 'open' | 'answered') => {
    const action = { type: 'choice', options: OPTIONS, recommended: 'o1', why: 'It holds the shade.' };
    return {
      id: 'A9',
      etag: state === 'open' ? 'etag-1' : 'etag-2',
      state,
      waiting: 'owner',
      topic: 'A7',
      agenda: {
        title: 'Which tree?',
        topic: 'A7',
        premise: 'A tree is wanted.',
        context: '',
        whereWeAre: 'Waiting.',
        links: { tasks: [], artifacts: [] },
        rounds: [
          {
            action,
            after: 'Then it is planted.',
            ...(state === 'answered'
              ? { reply: { at: '2026-12-24T01:00:00.000Z', by: 'owner', answer: { effect: 'answer', choice: 'o1' } } }
              : {}),
          },
        ],
      },
      action,
    };
  };
  const setupChoice = () => {
    const world = askWorld({ '': page([]) });
    world.daemon.asks.A9 = full(9, {
      type: 'agenda',
      from: undefined,
      about: { kind: 'machine' },
      raiser: 'board',
      title: 'Which tree?',
    });
    world.daemon.agendas.A9 = choiceAgenda('open');
    return tableOf(world);
  };
  it('a read that fails after the return keeps the last good ask and says it may be old', async () => {
    const table = setupChoice();
    const { runtime, go } = withFeed(table);
    const root = await open(runtime);
    go(false);
    table.world.daemon.refuse = 500;
    table.world.daemon.routes = {
      'GET /v1/agenda/asks/:ask': () => Object.assign(new Error('refused'), { status: 500, code: 'refused' }),
    };
    go(true);
    await afterTheReturn();
    expect(root.querySelector('[data-ask-lost]')).not.toBeNull();
    expect(root.textContent).toContain('Which tree?');
  });
});
