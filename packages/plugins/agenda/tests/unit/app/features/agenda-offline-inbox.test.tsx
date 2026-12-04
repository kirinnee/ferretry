import { afterEach, describe, expect, test } from 'bun:test';
import { type AgendaItem, type AgendaSnapshot, MACHINE_AGENDA_ID } from '@ferretry/core-asks/contract';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { publishLinkMode } from '@ferretry/plugin-connections/contract';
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

type RollupMode = 'ok' | 'fail' | 'never';

/** The one agenda client, faked at its seams: a real store, a real roll-up store over a scripted answer, and every board read recorded. */
const fakeClient = (
  daemon: DaemonConnection,
  rolled: Record<string, readonly AgendaItem[]>,
  mode: { rollup: RollupMode },
) => {
  const reads: string[] = [];
  const store = new DaemonAgendaStore();
  const rollup = new AgendaRollupStore(() =>
    callFromFetch(async () => {
      if (mode.rollup === 'never') return await new Promise<Response>(() => undefined);
      if (mode.rollup === 'fail') return new Response('{}', { status: 503 });
      return new Response(
        JSON.stringify({ sessions: Object.entries(rolled).map(([sessionId, items]) => ({ sessionId, items })) }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }, `https://${daemon.daemonId}.example.test`),
  );
  const read = async (_daemon: DaemonConnection, scope: DaemonSessionScope): Promise<void> => {
    reads.push(scope.sessionId);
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
  const client = { store, rollup, hydrate: read, revalidate: read } as unknown as DaemonAgendaClient;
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
  onInbox(useAgendaInboxModel(client, machines, timers));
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
