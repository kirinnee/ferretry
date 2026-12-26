import type { Cancel } from '@ferretry/kernel/contract';
import type { BusPeer, BusRequestId } from '@ferretry/kernel/contract/bus';
import { instantFromEpochMs, milliseconds } from '@ferretry/std';
import type { DaemonContext } from '@ferretry/kernel/manifest';
import type { FerretId, HarnessKey, RunnerLook, TailFileHarness } from '../../contract/index.ts';
import type { TailApi } from '../../contract/ports/tail.port.ts';
import type manifest from '../../manifest.ts';
import type { TailsApi } from '../../tail/lib/api.ts';
import { createTailDeliveryListener } from '../../tail/lib/delivery.ts';
import { createLookSender, paneLookOf } from '../../tail/lib/looks.ts';
import { createTailMirror } from '../../tail/lib/mirror.ts';
import { createProcessSpans } from '../../tail/lib/process-spans.ts';
import { createTailRoster } from '../../tail/lib/roster.ts';
import { createTailSupervisor } from '../../tail/lib/supervisor.ts';
import { sweepWhileUp } from '../../tail/lib/sweep.ts';
import type { FerretRegistry } from '../lib/registry/registry.ts';
import { createTailSendBridge } from '../lib/tail-send-bridge.ts';

/** How often the roster looks again while the host is up (ferrets with no file yet, ones a change touched, a slice of the rest). */
const TAIL_ROSTER_SWEEP_MS = 5_000;

/** How long a daemon that has just started may keep a reader waiting for a ferret's first rows, from when its ferrets are loaded. */
export const FIRST_ROWS_LIMIT_MS = 5_000;

export interface TailsDeps {
  readonly kernel: Pick<DaemonContext<typeof manifest>['kernel'], 'clock' | 'hosted' | 'lifecycle'>;
  readonly registry: Pick<FerretRegistry, 'list' | 'get'>;
  /** Resolves once the registry holds the ferrets found on disk. */
  readonly loaded: () => Promise<void>;
  readonly harnessOf: (key: HarnessKey) =>
    | {
        readonly tailFile?: TailFileHarness['tailFile'];
        readonly transcriptStamp?: (ferret: FerretId) => Promise<{ readonly file: string } | undefined>;
      }
    | undefined;
  /** The process that runs a ferret's harness now (the harness seam's `processIdentity`); `undefined`: unreadable or not offered. */
  readonly processIdentityOf?: (ferret: FerretId) => Promise<string | undefined>;
  /** Told once per start how long the chats waited for their first rows: counts and milliseconds, never a name. */
  readonly startReport?: (message: string) => void;
}

export interface Tails {
  /** This ferret started, changed state or was handed a message: ask again which transcript it writes. */
  refresh(ferret: string): void;
  /**
   * The turn watch took this masked look at the ferret's pane: hand it to the ferret's tail (an unchanged screen is sent again
   * only after 30 s; a look with no link, or for a ferret with no tail, is dropped). Never throws, never waits.
   */
  look(ferret: string, look: RunnerLook): void;
  /** What the ferrets port publishes of the mirror. */
  readonly port: Required<TailApi>;
}

/**
 * Tails run in the Tail host (FT-7b): the mirror follows every ferret's tail over the kernel's read-only `hosted` port, and
 * the roster says which ferrets have one. Nothing here starts the host; the kernel does, and tells this when it is up.
 */
export function wireTails({ kernel, registry, loaded, harnessOf, processIdentityOf, startReport }: TailsDeps): Tails {
  const live = () =>
    registry
      .list()
      .filter(ferret => ferret.state !== 'stopped')
      .map(ferret => ({ ferretId: ferret.id, harness: ferret.harness }));
  const roster = createTailRoster({
    nowMs: () => kernel.clock.nowMs(),
    after: kernel.clock.after,
    live,
    transcript: async ferret => {
      const record = registry.get(ferret as FerretId);
      const harness = record === undefined ? undefined : harnessOf(record.harness);
      // A harness that names its tail file apart from the live readout is asked that first; the rest name the file they prove.
      if (harness?.tailFile !== undefined) return await harness.tailFile(ferret as FerretId);
      const stamp = await harness?.transcriptStamp?.(ferret as FerretId);
      return stamp === undefined ? undefined : { file: stamp.file };
    },
  });
  let requests = 0;
  const boot = kernel.clock.nowMs();
  const newId = (): BusRequestId => {
    requests += 1;
    return `tails-${boot}-${requests}` as BusRequestId;
  };
  const looks = createLookSender({
    clock: kernel.clock,
    newId,
    attached: ferret => {
      const item = roster.list().find(held => held.ferretId === ferret);
      return item === undefined ? undefined : `${item.harness}\0${item.file}\0${item.format ?? ''}`;
    },
  });
  const stopRoster = roster.onChange(() => looks.keep(new Set(roster.list().map(item => item.ferretId))));
  const sends = createTailSendBridge({
    newId,
    stopped: ferret => registry.get(ferret as FerretId)?.state === 'stopped',
  });
  /** Ferrets whose log this daemon has read to its head, and who waits for that, while the daemon is starting. */
  const read = new Set<string>();
  const readers = new Map<string, Set<() => void>>();
  /** Ferrets whose first rows were not in when the start was over. */
  const late = new Set<string>();
  // Old rows stay on the host that owns the ferret's log, including a linked machine's log.
  const mirror = createTailMirror({
    newId,
    clock: kernel.clock,
    onDrained: (ferret, file) => sends.drained(ferret, file),
    onCaughtUp: ferret => {
      late.delete(ferret);
      if (startIsOver) return;
      if (!read.has(ferret)) lastRowsAt = kernel.clock.nowMs();
      read.add(ferret);
      for (const reader of readers.get(ferret) ?? []) reader();
      readers.delete(ferret);
    },
    onThisMachine: ferret => registry.get(ferret as FerretId)?.machine === undefined,
  });
  // Which process wrote a row: brackets of the same process identity around two fences of the host. A ferret placed on a linked machine
  // has no process here to read and its fence would be another machine's, so it proves nothing.
  const local = (ferret: string): boolean => registry.get(ferret as FerretId)?.machine === undefined;
  const spans = createProcessSpans({
    identify: async ferret => (local(ferret) ? await processIdentityOf?.(ferret as FerretId) : undefined),
    fence: ferret => mirror.fence(ferret),
  });
  // A tail send: the Tail host announces an attempt and this puts it on the channel (the Mailbox registers how).
  const delivery = createTailDeliveryListener({ newId });
  const supervisor = createTailSupervisor({
    clock: kernel.clock,
    mirror,
    roster,
    peer: () => kernel.hosted.peer<TailsApi>('tails') as BusPeer<TailsApi>,
  });
  let listed = false;
  /** The first look at the roster that saw the loaded ferrets. */
  let looked: Promise<void> | undefined;
  // The roster is looked at again every 5 s only while the host is up.
  const sweep = sweepWhileUp({
    clock: kernel.clock,
    everyMs: TAIL_ROSTER_SWEEP_MS,
    job: () => {
      const look = roster.tick();
      if (listed) looked ??= look;
    },
  });
  /** Parked, and not up again since: the slow retries in between pass through other states and change nothing for a reader. */
  let down = false;
  const downListeners = new Set<() => void>();
  let cancelLimit: Cancel | undefined;
  let hostIsUp: () => void = () => undefined;
  const hostUp = new Promise<void>(resolve => {
    hostIsUp = resolve;
  });
  let startIsOver = false;
  let listedAt = boot;
  let lastRowsAt = boot;
  let started: () => void = () => undefined;
  const startOver = new Promise<void>(resolve => {
    started = resolve;
  });
  /** From here on nobody waits: the limit ran out, the host is parked or there is none, or the daemon stops. */
  const endStart = (): void => {
    if (startIsOver) return;
    startIsOver = true;
    cancelLimit?.();
    for (const { ferretId } of roster.list()) if (!read.has(ferretId)) late.add(ferretId);
    read.clear();
    readers.clear();
    started();
  };
  /** The limit ran out or the host rests: let everybody go, and say once how the start went. */
  const reportAndEndStart = (): void => {
    if (startIsOver) return;
    // Counted before `endStart` forgets it. The roster is empty until its first look is over, which can take longer than the
    // limit: so the ferrets that run are counted too, and the worst start is the last one to be silent about.
    const running = live().length;
    const found = roster.list().length;
    const inTime = roster.list().filter(({ ferretId }) => read.has(ferretId)).length;
    const line = `after this start ${running} ferrets run and the logs of ${found} were found; ${inTime} of these had their first rows${
      inTime === 0 ? '' : `, the last ${Math.max(0, lastRowsAt - listedAt)} ms after the ferrets were loaded`
    }, ${found - inTime} had none yet after ${kernel.clock.nowMs() - listedAt} ms`;
    endStart();
    if (running > 0) startReport?.(line);
  };
  /** The sweep of the host's start may have looked before the ferrets were loaded, and the next one is 5 s away. */
  const firstLook = async (): Promise<void> => {
    await loaded();
    looked ??= roster.tick();
    await looked;
  };
  const firstRows = async (ferret: string): Promise<void> => {
    await hostUp;
    await firstLook();
    if (read.has(ferret) || !roster.list().some(item => item.ferretId === ferret)) return;
    await new Promise<void>(resolve => {
      const waiting = readers.get(ferret) ?? new Set();
      readers.set(ferret, waiting.add(resolve));
    });
  };
  /** While the daemon starts, "no tail" and "an empty tail" say nothing about a conversation: a ferret waits for its own rows. */
  const ready = async (ferret: string): Promise<void> => {
    if (!startIsOver) await Promise.race([startOver, firstRows(ferret)]).catch(() => undefined);
  };
  let hosted = false;
  const stopState = kernel.hosted.onState('tails', state => {
    hosted = true;
    if (state === 'up') hostIsUp();
    if (state === 'parked') reportAndEndStart();
    const was = down;
    down = state === 'parked' || (down && state !== 'up');
    if (down && !was) for (const listener of [...downListeners]) listener();
    supervisor.onState(state);
    sweep.onState(state);
    delivery.onState(state, () => kernel.hosted.peer<TailsApi>('tails') as BusPeer<TailsApi>);
    sends.onState(state, () => kernel.hosted.peer<TailsApi>('tails') as BusPeer<TailsApi>);
    looks.onState(state, () => kernel.hosted.peer<TailsApi>('tails') as BusPeer<TailsApi>);
  });
  // The port says the state at once when there is such a host, and nothing when there is none.
  if (!hosted) endStart();
  // Not before the composition that builds this has run to its end: `loaded` is one of its later parts.
  void Promise.resolve()
    .then(loaded)
    .then(
      () => {
        listed = true;
        listedAt = kernel.clock.nowMs();
        if (!startIsOver) cancelLimit = kernel.clock.after(milliseconds(FIRST_ROWS_LIMIT_MS), reportAndEndStart);
      },
      () => endStart(),
    );
  void hostUp.then(firstLook).catch(() => undefined);
  kernel.lifecycle.onStop(async () => {
    endStart();
    sweep.stop();
    stopState();
    stopRoster();
    supervisor.stop();
    delivery.stop();
    sends.stop();
  });
  return {
    refresh: ferret => void roster.refreshFerret(ferret),
    look: (ferret, look) => {
      const pane = paneLookOf(look, instantFromEpochMs(kernel.clock.nowMs()));
      if (pane !== undefined) looks.offer(ferret, pane);
    },
    port: {
      tailFeed: mirror.feed,
      tailView: ferret => mirror.view(ferret),
      tailSend: ferret => (mirror.view(ferret) === undefined ? undefined : sends.port(ferret)),
      tailPage: (ferret, before, max) => mirror.page(ferret, before, max),
      tailAfter: (ferret, after, max) => mirror.after(ferret, after, max),
      tailAround: (ferret, place, before, after) => mirror.around(ferret, place, before, after),
      tailSearch: (ferret, query) => mirror.search(ferret, query),
      tailRecord: (ferret, recordId) => mirror.record(ferret, recordId),
      registerTailDelivery: handler => delivery.register(handler),
      tailProcess: {
        observe: ferret => spans.observe(ferret),
        processOf: (ferret, record) => spans.processOf(ferret, record),
      },
      tailHost: {
        down: () => down,
        onDown: listener => {
          downListeners.add(listener);
          return () => void downListeners.delete(listener);
        },
        ready,
        late: ferret => late.has(ferret),
      },
    },
  };
}
