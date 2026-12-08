import { afterEach, describe, expect, test } from 'bun:test';
import { type AgendaItem, type AgendaSnapshot, MACHINE_AGENDA_ID } from '@ferretry/core-asks/contract';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { publishLinkMode } from '@ferretry/plugin-connections/contract';
import { useState } from 'react';
import { AnswerReceipts } from '../../../../app/lib/answer-receipts.ts';
import type { SessionAgendaSummary } from '../../../../contract/wire.ts';
import { AgendaInboxPage } from '../../../../app/features/agenda/agenda-inbox-page.tsx';
import {
  type AgendaInbox,
  type AgendaInboxMachine,
  useAgendaInboxModel,
} from '../../../../app/hooks/use-agenda-inbox.ts';
import type { DaemonAgendaClient } from '../../../../app/lib/agenda-client.ts';
import { AgendaRollupStore } from '../../../../app/lib/agenda-rollup.ts';
import { DaemonAgendaStore } from '../../../../app/lib/agenda-store.ts';
import type { DeferredTimers } from '../../../../app/lib/agenda-inbox.ts';
import { daemonConnection, type DaemonConnection, type DaemonSessionScope } from '../../../../app/shell.ts';
import { callFromFetch } from '../../../support/app/call-from-fetch.ts';
import { heldWorld } from '../../../support/app/held-roll-up.ts';
import type { AgendaCall } from '../../../../app/lib/agenda-call.ts';
import { fakeInbox, InboxHarness } from '../../../support/app/agenda-inbox.tsx';
import { sessionView } from '../../../support/app/sessions.ts';
ensureDom();

const at = (minutes: number): string => new Date(Date.UTC(2026, 11, 3, 12, minutes)).toISOString();

const summary: SessionAgendaSummary = { open: 1, first: 'A1', ask: 'Rebase now?', latestAt: at(1) };

const rolledItem = (id: string, extra: Record<string, unknown> = {}): AgendaItem =>
  ({
    id,
    source: 'agent-raised',
    sourceRef: null,
    subject: `Ask ${id}`,
    why: 'Because.',
    waitingSince: at(1),
    howToResolve: 'Answer it.',
    raisedBy: 'agent',
    raisedBySession: 'x',
    raisedByName: null,
    ...extra,
  }) as AgendaItem;

type RollupMode = 'ok' | 'fail' | 'never' | 'gate';

/** The one agenda client, faked at its seams: a real store, a real roll-up store over a scripted answer, and every board read recorded. */
const fakeClient = (
  daemon: DaemonConnection,
  rolled: Record<string, readonly AgendaItem[]>,
  mode: { rollup: RollupMode; board?: 'ok' | 'fail' | 'never'; gate?: Promise<void>; heldClient?: AgendaCall },
) => {
  const reads: string[] = [];
  const store = new DaemonAgendaStore();
  const rollup = new AgendaRollupStore(
    mode.heldClient !== undefined
      ? () => mode.heldClient as AgendaCall
      : () =>
          callFromFetch(async () => {
            if (mode.rollup === 'never') return await new Promise<Response>(() => undefined);
            if (mode.rollup === 'gate') await mode.gate;
            if (mode.rollup === 'fail') return new Response('{}', { status: 503 });
            return new Response(
              JSON.stringify({ sessions: Object.entries(rolled).map(([sessionId, items]) => ({ sessionId, items })) }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }, `https://${daemon.daemonId}.example.test`),
  );
  const read = async (_daemon: DaemonConnection, scope: DaemonSessionScope): Promise<void> => {
    reads.push(scope.sessionId);
    if (mode.board === 'fail' && scope.sessionId !== MACHINE_AGENDA_ID) throw new Error('the board read failed');
    if (mode.board === 'never' && scope.sessionId !== MACHINE_AGENDA_ID)
      return await new Promise<void>(() => undefined);
    const items = scope.sessionId === MACHINE_AGENDA_ID ? [] : [...(rolled[scope.sessionId] ?? [])];
    const board: AgendaSnapshot = {
      v: 1,
      sessionId: scope.sessionId,
      items,
      resolved: [],
      count: items.length,
      parseErrors: 0,
      updatedAt: at(0),
    };
    store.applySnapshot(scope, board);
  };
  const client = {
    store,
    rollup,
    hydrate: read,
    revalidate: read,
    openBoard: read,
  } as unknown as DaemonAgendaClient;
  return { client, reads };
};

const manualTimers = () => {
  const due: (() => void)[] = [];
  const timers: DeferredTimers = {
    setTimeout: run => {
      due.push(run);
      return due.length;
    },
    clearTimeout: () => undefined,
    now: () => 0,
  };
  const fire = (): void => {
    for (const run of due.splice(0)) run();
  };
  return { timers, fire };
};

function Probe({
  client,
  machines,
  timers,
  onInbox,
}: {
  readonly client: DaemonAgendaClient;
  readonly machines: readonly AgendaInboxMachine[];
  readonly timers: DeferredTimers;
  readonly onInbox: (inbox: AgendaInbox) => void;
}) {
  // Its own receipts: the shared `answerReceipts` would carry an answer scheduled here into every later file of the process.
  const [receipts] = useState(() => new AnswerReceipts());
  onInbox(useAgendaInboxModel(client, machines, timers, undefined, receipts));
  return null;
}

const settle = async (): Promise<void> => {
  for (let spin = 0; spin < 6; spin += 1)
    await interact(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
};

let view: Mounted | null = null;
let withdrawMode: (() => void) | undefined;
const release = async (): Promise<void> => {
  const mounted = view;
  view = null;
  await mounted?.unmount();
};
afterEach(async () => {
  await release();
  withdrawMode?.();
  withdrawMode = undefined;
});

const setMode = (mode: 'normal' | 'saver'): void => {
  withdrawMode = publishLinkMode({ linkMode: () => mode, subscribe: () => () => undefined });
};

const machineOf = (daemon: DaemonConnection): readonly AgendaInboxMachine[] => [
  { connection: daemon, name: 'Studio', sessions: [sessionView('a', { state: { agenda: summary } })] },
];

const mountInbox = async (daemon: DaemonConnection, client: DaemonAgendaClient, timers: DeferredTimers) => {
  let inbox: AgendaInbox | null = null;
  const machines = machineOf(daemon);
  view = await mount(<Probe client={client} machines={machines} onInbox={value => (inbox = value)} timers={timers} />);
  await settle();
  return (): AgendaInbox => inbox as unknown as AgendaInbox;
};

describe('the Inbox in the high performance mode (text first)', () => {
  test('lists the cards from the roll-up and reads no ferret’s board until a card is opened', async () => {
    setMode('saver');
    const studio = daemonConnection({ daemonId: 'bn-text-first' });
    const { client, reads } = fakeClient(studio, { a: [rolledItem('A1', { askVersion: 2 })] }, { rollup: 'ok' });
    const inbox = await mountInbox(studio, client, manualTimers().timers);

    expect(reads.filter(session => session !== MACHINE_AGENDA_ID)).toEqual([]);
    expect(inbox().cards.map(card => card.item.id)).toEqual(['A1']);
    expect(inbox().total).toBe(1);
    expect(inbox().reading).toBe(false);
    // What an answer needs to be right comes with the roll-up's item: the ask the person was shown.
    expect(inbox().cards[0]?.item.askVersion).toBe(2);

    const [card] = inbox().cards;
    await interact(() => {
      if (card !== undefined) {
        inbox().loadBoard?.(card);
        inbox().loadBoard?.(card);
      }
    });
    await settle();
    expect(
      reads.filter(session => session === 'a'),
      'tapping reads the board, once',
    ).toEqual(['a']);
    expect(inbox().cards.map(entry => entry.item.id)).toEqual(['A1']);
  });

  test('the same Inbox in the normal mode reads the board for the list, as ever', async () => {
    const studio = daemonConnection({ daemonId: 'bn-normal' });
    const { client, reads } = fakeClient(studio, { a: [rolledItem('A1')] }, { rollup: 'ok' });
    const inbox = await mountInbox(studio, client, manualTimers().timers);
    expect(reads).toContain('a');
    expect(inbox().cards.map(card => card.item.id)).toEqual(['A1']);
    expect(inbox().loadBoard).toBeDefined();
  });

  test('a roll-up that cannot be read says so, never a spinner or "Nothing needs you"', async () => {
    setMode('saver');
    const studio = daemonConnection({ daemonId: 'bn-text-failed' });
    const { client, reads } = fakeClient(studio, { a: [rolledItem('A1')] }, { rollup: 'fail' });
    const inbox = await mountInbox(studio, client, manualTimers().timers);
    expect(reads.filter(session => session !== MACHINE_AGENDA_ID)).toEqual([]);
    expect(inbox().reading).toBe(false);
    expect(inbox().unreachable?.map(machine => machine.machineName)).toEqual(['Studio']);
  });
});

const storedBoard = (sessionId: string, items: readonly AgendaItem[]): AgendaSnapshot => ({
  v: 1,
  sessionId,
  items: [...items],
  resolved: [],
  count: items.length,
  parseErrors: 0,
  updatedAt: at(0),
});

const boardReads = (reads: readonly string[]): readonly string[] => reads.filter(id => id !== MACHINE_AGENDA_ID);

describe('the Inbox in the high performance mode: round 1', () => {
  test('Find and the non-Open filters read the roll-ups and no ferret’s board', async () => {
    setMode('saver');
    const studio = daemonConnection({ daemonId: 'bn-find-saver' });
    const { client, reads } = fakeClient(studio, { a: [rolledItem('A1')] }, { rollup: 'ok' });
    const inbox = await mountInbox(studio, client, manualTimers().timers);

    await interact(() => inbox().loadResolved());
    await settle();

    expect(boardReads(reads)).toEqual([]);
    expect(inbox().cards.map(card => card.item.id)).toEqual(['A1']);
  });

  test('a held board never hides a newer roll-up: the card is the newer ask and the answer carries its version', async () => {
    setMode('saver');
    const studio = daemonConnection({ daemonId: 'bn-newer-rollup' });
    const { client } = fakeClient(
      studio,
      { a: [rolledItem('A1', { askVersion: 2 })] },
      { rollup: 'ok', board: 'fail' },
    );
    // The board this device holds is the ask as it was (v1), and its refresh fails.
    client.store.applySnapshot(
      { daemonId: studio.daemonId, sessionId: 'a' },
      storedBoard('a', [rolledItem('A1', { askVersion: 1 })]),
    );
    const inbox = await mountInbox(studio, client, manualTimers().timers);

    const [card] = inbox().cards;
    expect(card?.item.askVersion).toBe(2);
    await interact(() => {
      if (card !== undefined) {
        inbox().loadBoard?.(card);
        inbox().deferred.schedule(card, { kind: 'resolve', label: 'Ship' });
      }
    });
    await settle();
    const [pending] = inbox().deferredState.pending;
    expect(pending?.action).toMatchObject({ kind: 'resolve', askVersion: 2 });
  });

  test('keeps a held board’s own item when it is the newer one', async () => {
    setMode('saver');
    const studio = daemonConnection({ daemonId: 'bn-newer-board' });
    const { client } = fakeClient(studio, { a: [rolledItem('A1', { askVersion: 1 })] }, { rollup: 'ok' });
    client.store.applySnapshot(
      { daemonId: studio.daemonId, sessionId: 'a' },
      storedBoard('a', [rolledItem('A1', { askVersion: 3 })]),
    );
    const inbox = await mountInbox(studio, client, manualTimers().timers);
    expect(inbox().cards.map(card => card.item.askVersion)).toEqual([3]);
  });
});

describe('the Inbox draws the roll-up this device holds, before the machine answers', () => {
  /** The device already holds the roll-up of one ask (an earlier page load read it); this is the next page load. */
  const device = async (id: string, daemonState: { hang?: boolean; refuse?: number } = {}) => {
    const studio = daemonConnection({ daemonId: id });
    const world = heldWorld({ '': { sessions: [{ sessionId: 'a', items: [heldItem('A1')] }] } }, () => 1_000);
    const earlier = fakeClient(studio, {}, { rollup: 'ok', heldClient: world.client() });
    await mountInbox(studio, earlier.client, manualTimers().timers);
    await release();
    world.daemon.hang = daemonState.hang === true;
    world.daemon.refuse = daemonState.refuse;
    return { studio, world };
  };
  const heldItem = (id: string): AgendaItem =>
    rolledItem(id, { ask: { kind: 'multiple-choice', options: [{ label: 'Ship' }, { label: 'Hold' }] } });

  test('the held rows are drawn at once while the roll-up is still pending, with no grace, and answer nothing', async () => {
    const { studio, world } = await device('bn-held-pending', { hang: true });
    const slow = fakeClient(studio, {}, { rollup: 'ok', heldClient: world.client() });
    const inbox = await mountInbox(studio, slow.client, manualTimers().timers);

    const [machine] = inbox().held ?? [];
    expect(machine?.machineName).toBe('Studio');
    expect(machine?.items.map(row => row.title)).toEqual(['Ask A1']);
    expect(machine?.savedAt).toBe(1_000);
    // Held rows are never live: not cards, not counted, and "Nothing needs you" is never said of them.
    expect(inbox().cards).toEqual([]);
    expect(inbox().total).toBe(0);

    const fake = fakeInbox();
    view = await mount(
      <InboxHarness
        cards={[]}
        pending={inbox().pending}
        fake={fake}
        render={model => (
          <AgendaInboxPage
            inbox={{ ...model, ...(inbox().held === undefined ? {} : { held: inbox().held }) }}
            now={1_000 + 5 * 60_000}
            onNavigate={() => undefined}
            phone={false}
          />
        )}
      />,
    );
    const text = view.container.textContent ?? '';
    expect(text).toContain('Ask A1');
    expect(text).toContain('Ship · Hold');
    expect(text).toMatch(/As of \d{1,2}:\d{2}/u);
    expect(text).not.toContain('Nothing needs you');
    expect(view.container.querySelectorAll('[data-agenda-held-machine] button')).toHaveLength(0);
    expect(view.container.querySelectorAll('[data-agenda-row]')).toHaveLength(0);
  });

  test('a held row young enough is not marked, and the marks go once the machine has answered', async () => {
    const { studio, world } = await device('bn-held-mark', { hang: true });
    const slow = fakeClient(studio, {}, { rollup: 'ok', heldClient: world.client() });
    const inbox = await mountInbox(studio, slow.client, manualTimers().timers);
    const fake = fakeInbox();
    view = await mount(
      <InboxHarness
        cards={[]}
        pending={inbox().pending}
        fake={fake}
        render={model => (
          <AgendaInboxPage
            inbox={{ ...model, ...(inbox().held === undefined ? {} : { held: inbox().held }) }}
            now={1_000 + 9_000}
            onNavigate={() => undefined}
            phone={false}
          />
        )}
      />,
    );
    expect(view.container.textContent ?? '').toContain('Ask A1');
    expect(view.container.textContent ?? '').not.toContain('As of');
  });

  test('is not drawn once the machine has answered, even with a 304: the live rows replace them', async () => {
    const { studio, world } = await device('bn-held-landed');
    const live = fakeClient(studio, { a: [heldItem('A1')] }, { rollup: 'ok', heldClient: world.client() });
    const inbox = await mountInbox(studio, live.client, manualTimers().timers);
    expect(world.daemon.asked.at(-1)?.ifNoneMatch).toBeDefined();
    expect(inbox().held).toBeUndefined();
    expect(inbox().cards.map(card => card.item.id)).toEqual(['A1']);
  });

  test('a machine that refuses this device keeps the held rows drawn under "Can’t reach", and a wiped store draws none', async () => {
    const { studio, world } = await device('bn-held-down', { refuse: 503 });
    const down = fakeClient(studio, {}, { rollup: 'ok', heldClient: world.client() });
    const inbox = await mountInbox(studio, down.client, manualTimers().timers);
    expect(inbox().held?.[0]?.items.map(row => row.title)).toEqual(['Ask A1']);
    expect(inbox().unreachable?.map(machine => machine.machineName)).toEqual(['Studio']);
    await release();

    // The shell wipes the device's store on an unpair or a `4403`: the next page has nothing to draw.
    await world.store.wipe();
    const after = fakeClient(studio, {}, { rollup: 'ok', heldClient: world.client() });
    const next = await mountInbox(studio, after.client, manualTimers().timers);
    expect(next().held).toBeUndefined();
  });

  test('a held roll-up with nothing waiting says so, and still never says "Nothing needs you"', async () => {
    const studio = daemonConnection({ daemonId: 'bn-held-empty' });
    const world = heldWorld({ '': { sessions: [] } }, () => 1_000);
    const earlier = fakeClient(studio, {}, { rollup: 'ok', heldClient: world.client() });
    await mountInbox(studio, earlier.client, manualTimers().timers);
    await release();
    world.daemon.hang = true;
    const slow = fakeClient(studio, {}, { rollup: 'ok', heldClient: world.client() });
    const inbox = await mountInbox(studio, slow.client, manualTimers().timers);
    const fake = fakeInbox();
    view = await mount(
      <InboxHarness
        cards={[]}
        pending={inbox().pending}
        fake={fake}
        render={model => (
          <AgendaInboxPage
            inbox={{ ...model, ...(inbox().held === undefined ? {} : { held: inbox().held }) }}
            now={1_000}
            onNavigate={() => undefined}
            phone={false}
          />
        )}
      />,
    );
    const text = view.container.textContent ?? '';
    expect(text).toContain('Nothing was waiting on Studio then.');
    expect(text).not.toContain('Nothing needs you');
  });

  test('in the normal mode the cards come from the roll-up the moment it answers, not after every board has been read', async () => {
    const studio = daemonConnection({ daemonId: 'bn-normal-rollup-first' });
    const { client, reads } = fakeClient(studio, { a: [rolledItem('A1')] }, { rollup: 'ok', board: 'never' });
    const inbox = await mountInbox(studio, client, manualTimers().timers);
    expect(reads).toContain('a');
    expect(inbox().cards.map(card => card.item.id)).toEqual(['A1']);
    expect(inbox().reading).toBe(false);
  });
});
