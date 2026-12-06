import { afterEach, describe, expect, test } from 'bun:test';
import { type AgendaItem, type AgendaSnapshot, MACHINE_AGENDA_ID } from '@ferretry/core-asks/contract';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { publishLinkMode } from '@ferretry/plugin-connections/contract';
import { useState } from 'react';
import { AnswerReceipts } from '../../../../app/lib/answer-receipts.ts';
import app from '../../../../app/index.ts';
import type { SessionAgendaSummary } from '../../../../contract/wire.ts';
import { AgendaInboxPage } from '../../../../app/features/agenda/agenda-inbox-page.tsx';
import {
  type AgendaInbox,
  type AgendaInboxMachine,
  useAgendaInboxModel,
} from '../../../../app/hooks/use-agenda-inbox.ts';
import { offlineCopy } from '../../../../app/features/offline-copy/offline-copy.ts';
import { pstClock } from '../../../../app/features/offline-copy/pst-clock.ts';
import { PENDING_GRACE_MS } from '../../../../app/features/offline-copy/use-offline-copy.ts';
import type { DaemonAgendaClient } from '../../../../app/lib/agenda-client.ts';
import { AgendaRollupStore } from '../../../../app/lib/agenda-rollup.ts';
import { DaemonAgendaStore } from '../../../../app/lib/agenda-store.ts';
import type { DeferredTimers } from '../../../../app/lib/agenda-inbox.ts';
import { daemonConnection, type DaemonConnection, type DaemonSessionScope } from '../../../../app/shell.ts';
import { callFromFetch } from '../../../support/app/call-from-fetch.ts';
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
  mode: { rollup: RollupMode; board?: 'ok' | 'fail'; gate?: Promise<void> },
) => {
  const reads: string[] = [];
  const store = new DaemonAgendaStore();
  const rollup = new AgendaRollupStore(() =>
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

describe('the Inbox offline copy', () => {
  test('a read that landed is kept, and shown with its time when the machine cannot be reached next', async () => {
    const studio = daemonConnection({ daemonId: 'bn-offline' });
    const live = fakeClient(
      studio,
      { a: [rolledItem('A1', { ask: { kind: 'multiple-choice', options: [{ label: 'Ship' }, { label: 'Hold' }] } })] },
      { rollup: 'ok' },
    );
    await mountInbox(studio, live.client, manualTimers().timers);
    await settle();
    await release();
    const kept = await offlineCopy().read('bn-offline');
    expect(kept?.items.map(entry => entry.title)).toEqual(['Ask A1']);

    // The next open: the machine cannot be reached.
    const down = fakeClient(studio, {}, { rollup: 'fail' });
    const inbox = await mountInbox(studio, down.client, manualTimers().timers);
    const [copy] = inbox().offline ?? [];
    expect(copy?.machineName).toBe('Studio');
    expect(copy?.items.map(entry => entry.title)).toEqual(['Ask A1']);
    expect(inbox().cards).toEqual([]);
    expect(inbox().unreachable?.map(machine => machine.machineName)).toEqual(['Studio']);

    // The page: the copy under "Can’t reach", read only, its time in Pacific, and never "Nothing needs you".
    const fake = fakeInbox();
    await release();
    view = await mount(
      <InboxHarness
        cards={[]}
        fake={fake}
        render={model => (
          <AgendaInboxPage
            inbox={{ ...model, ...(inbox().offline === undefined ? {} : { offline: inbox().offline }) }}
            onNavigate={() => undefined}
            phone={false}
          />
        )}
        unreachable={[{ daemonId: studio.daemonId, machineName: 'Studio' }]}
      />,
    );
    const text = view.container.textContent ?? '';
    expect(text).toContain('Can’t reach Studio.');
    expect(text).toContain(`Offline copy, as of ${pstClock(copy?.savedAt ?? 0)}`);
    expect(text).toContain('Ask A1');
    expect(text).toContain('Ship · Hold');
    expect(text).not.toContain('Nothing needs you');
    expect(view.container.querySelectorAll('[data-agenda-offline-copy] button')).toHaveLength(0);
    // A copy row is never mistaken for a live row (a page that clicks the first `[data-agenda-row]` must find a live one).
    expect(view.container.querySelectorAll('[data-agenda-row]')).toHaveLength(0);
  });

  test('a pending read draws the copy only after a short grace, so a good link never flashes it', async () => {
    const studio = daemonConnection({ daemonId: 'bn-grace' });
    await offlineCopy().save('bn-grace', [
      { ferretId: 'a', id: 'A1', title: 'Old ask', body: '', options: [], status: 'open', updatedAt: at(0) },
    ]);
    const slow = fakeClient(studio, {}, { rollup: 'never' });
    const { timers, fire } = manualTimers();
    const inbox = await mountInbox(studio, slow.client, timers);
    expect(inbox().offline).toBeUndefined();
    expect(PENDING_GRACE_MS).toBeGreaterThan(0);
    await interact(() => fire());
    await settle();
    expect(inbox().offline?.[0]?.items.map(entry => entry.title)).toEqual(['Old ask']);
    await offlineCopy().wipe('bn-grace');
  });

  test('is not drawn once the live read has landed', async () => {
    const studio = daemonConnection({ daemonId: 'bn-landed' });
    await offlineCopy().save('bn-landed', [
      { ferretId: 'a', id: 'A1', title: 'Old ask', body: '', options: [], status: 'open', updatedAt: at(0) },
    ]);
    const live = fakeClient(studio, { a: [rolledItem('A2')] }, { rollup: 'ok' });
    const { timers, fire } = manualTimers();
    const inbox = await mountInbox(studio, live.client, timers);
    await interact(() => fire());
    await settle();
    expect(inbox().offline).toBeUndefined();
    expect(inbox().cards.map(card => card.item.id)).toEqual(['A2']);
    await offlineCopy().wipe('bn-landed');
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

describe('the offline copy: round 1', () => {
  const diskCopy = (id: string) =>
    offlineCopy().save(id, [
      { ferretId: 'a', id: 'A1', title: 'Old ask', body: '', options: [], status: 'open', updatedAt: at(0) },
    ]);

  test('a copy is not drawn beside live rows read from a board while the roll-up is still pending', async () => {
    const studio = daemonConnection({ daemonId: 'bn-copy-beside-live' });
    await diskCopy('bn-copy-beside-live');
    const slow = fakeClient(studio, { a: [rolledItem('A2')] }, { rollup: 'never' });
    const { timers, fire } = manualTimers();
    const inbox = await mountInbox(studio, slow.client, timers);
    await interact(() => fire());
    await settle();
    expect(inbox().cards.map(card => card.item.id)).toEqual(['A2']);
    expect(inbox().offline).toBeUndefined();
    await offlineCopy().wipe('bn-copy-beside-live');
  });

  test('stays suppressed after a complete roll-up that is empty', async () => {
    const studio = daemonConnection({ daemonId: 'bn-copy-empty-rollup' });
    await diskCopy('bn-copy-empty-rollup');
    const live = fakeClient(studio, {}, { rollup: 'ok' });
    const { timers, fire } = manualTimers();
    const inbox = await mountInbox(studio, live.client, timers);
    await interact(() => fire());
    await settle();
    expect(inbox().offline).toBeUndefined();
    await offlineCopy().wipe('bn-copy-empty-rollup');
  });

  test('a 4403 wipe takes the copy the Inbox already decrypted, not only the row', async () => {
    const studio = daemonConnection({ daemonId: 'bn-copy-refused' });
    await diskCopy('bn-copy-refused');
    const down = fakeClient(studio, {}, { rollup: 'fail' });
    const inbox = await mountInbox(studio, down.client, manualTimers().timers);
    expect(inbox().offline?.[0]?.items.map(entry => entry.title)).toEqual(['Old ask']);

    await interact(async () => {
      await app.shell.refused?.('bn-copy-refused');
    });
    await settle();
    expect(inbox().offline).toBeUndefined();
    expect(await offlineCopy().read('bn-copy-refused')).toBeNull();
    await offlineCopy().wipe('bn-copy-refused');
  });

  test('a roll-up that completes right after a 4403 saves nothing, and a read made after it does', async () => {
    const studio = daemonConnection({ daemonId: 'bn-copy-race' });
    let open: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      open = resolve;
    });
    const mode: { rollup: RollupMode; gate: Promise<void> } = { rollup: 'gate', gate };
    const racing = fakeClient(studio, { a: [rolledItem('A1')] }, mode);
    const inbox = await mountInbox(studio, racing.client, manualTimers().timers);

    await interact(async () => {
      await app.shell.refused?.('bn-copy-race');
    });
    await interact(() => open());
    await settle();
    expect(inbox().parked).toBeDefined();
    expect(await offlineCopy().read('bn-copy-race'), 'the refused machine’s copy is not re-created').toBeNull();

    // The machine is reachable again: one read fails, the next lands, and the copy is kept once more.
    mode.rollup = 'fail';
    await interact(() => inbox().loadResolved());
    await settle();
    mode.rollup = 'ok';
    await interact(() => inbox().loadResolved());
    await settle();
    expect((await offlineCopy().read('bn-copy-race'))?.items.map(entry => entry.title)).toEqual(['Ask A1']);
    await offlineCopy().wipe('bn-copy-race');
  });
});

describe('the offline copy: round 2 (the refusal lives in the copy store, ordered by when each read began)', () => {
  const titles = async (id: string) => (await offlineCopy().read(id))?.items.map(entry => entry.title);

  test('a refusal that lands while the Inbox is not mounted does not stop the next complete read from saving', async () => {
    const studio = daemonConnection({ daemonId: 'bn-r2-unmounted' });
    const live = fakeClient(studio, { a: [rolledItem('A1')] }, { rollup: 'ok' });
    await mountInbox(studio, live.client, manualTimers().timers);
    expect(await titles('bn-r2-unmounted')).toEqual(['Ask A1']);

    // The Inbox is closed when the machine refuses this device: nothing in the page hears it.
    await release();
    await app.shell.refused?.('bn-r2-unmounted');
    expect(await titles('bn-r2-unmounted')).toBeUndefined();

    // Back on the Inbox: its first complete read (the same items) began after the refusal, so the copy is kept again.
    await mountInbox(studio, live.client, manualTimers().timers);
    await interact(() => live.client.rollup.read(studio));
    await settle();
    expect(await titles('bn-r2-unmounted')).toEqual(['Ask A1']);
    await offlineCopy().wipe('bn-r2-unmounted');
  });

  test('a re-pair after a refusal keeps the copy again: the new record’s first complete read saves it', async () => {
    const studio = daemonConnection({ daemonId: 'bn-r2-repair' });
    const live = fakeClient(studio, { a: [rolledItem('A1')] }, { rollup: 'ok' });
    await mountInbox(studio, live.client, manualTimers().timers);
    await interact(async () => {
      await app.shell.refused?.('bn-r2-repair');
    });
    await settle();
    expect(await titles('bn-r2-repair')).toBeUndefined();

    // The record is replaced without an unpair hook: the half only forgets the machine's roll-up.
    await release();
    live.client.rollup.clearDaemon(studio.daemonId);
    await mountInbox(studio, live.client, manualTimers().timers);
    await interact(() => live.client.rollup.read(studio));
    await settle();
    expect(await titles('bn-r2-repair')).toEqual(['Ask A1']);
    await offlineCopy().wipe('bn-r2-repair');
  });

  test('a read that began before the refusal never saves, and a skipped save is not remembered as a saved one', async () => {
    const studio = daemonConnection({ daemonId: 'bn-r2-before' });
    let open: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      open = resolve;
    });
    const mode: { rollup: RollupMode; gate: Promise<void> } = { rollup: 'gate', gate };
    const racing = fakeClient(studio, { a: [rolledItem('A1')] }, mode);
    await mountInbox(studio, racing.client, manualTimers().timers);

    await interact(async () => {
      await app.shell.refused?.('bn-r2-before');
    });
    await interact(() => open());
    await settle();
    expect(await titles('bn-r2-before'), 'the read in flight at the refusal saved nothing').toBeUndefined();

    // The same items again, from a read that began after it: kept (the skipped save left no signature behind).
    mode.rollup = 'ok';
    await interact(() => racing.client.rollup.read(studio));
    await settle();
    expect(await titles('bn-r2-before')).toEqual(['Ask A1']);
    await offlineCopy().wipe('bn-r2-before');
  });
});
