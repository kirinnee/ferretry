import {
  SEND_TEXT_MAX_BYTES,
  type ChannelKind,
  type FerretsApi,
  type FerretTailView,
  type TailSendAccess,
  type SendProof,
} from '@ferretry/core-ferrets/contract';
import type { Clock, Cancel } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  KeyedSerialExecutor,
  SendRefused,
  harnessFamily,
  type LedgerRecord,
  type SendLedger,
  type SendResult,
  type SessionId,
} from '../../../contract/index.ts';
import { nativeAdmission } from './native-admission.ts';
import { typedAdmission } from './typed-admission.ts';
import { typedSession } from './typed-session.ts';
import { readDeliveryChannel } from './admission-channel.ts';
import { wordKey } from './words.ts';
import { attemptRead } from './attempt-read.ts';
import { NativeSession } from './native-session.ts';
import { nativeStoreView, type NativeStore } from './native-store-view.ts';
import { nativeProofGate } from './native-proof-gate.ts';
import { SendOwnership } from './ownership.ts';
import { orderedTrackerRows } from './ordered-view.ts';
import { lastAttempt, newEntry, type SendEntry } from './rules.ts';
import { AttemptStoreFull, encodedBytes, prepareEntry } from './entry-storage.ts';
import type { TailRouting } from './routing.ts';
import type { ClaudeChannel } from '../../../contract/index.ts';
import type { OwnedSnapshot } from './owned-acts.ts';

const open = (row: LedgerRecord): boolean => row.fate === 'accepted' || row.fate === 'queued';
const queued = (ferret: SessionId, sendId: string): SendResult => ({
  ferret,
  sendId,
  disposition: 'queued',
  fate: 'accepted',
  waitReason: 'busy',
});

/** Looks for a window after a boot look found none: 1, 2, 4 … 128 s, about four minutes in all. */
const LATER_LOOKS = 8;

interface Cell {
  readonly serial: KeyedSerialExecutor;
  /** Owner facts only: never cache the public ledger's message bodies. Ownership cannot return to Tail. */
  readonly mailbox: Set<string>;
  readonly tail: Set<string>;
  readonly canonical: Set<string>;
  readonly publishing: Set<string>;
  graph?: Promise<Graph>;
  running?: Promise<void>;
  timer?: Cancel;
  /** The next look for a Tail window that was not there yet when unconfirmed rows were read. */
  later?: Cancel | undefined;
  hostDownSince?: number;
  wanted: boolean;
  stopped: boolean;
  warned: boolean;
}

interface Graph {
  readonly store: NativeStore;
  readonly session: NativeSession;
  readonly ownership: SendOwnership;
  readonly view: FerretTailView;
  readonly port: TailSendAccess;
}

interface ProjectionContext {
  readonly aliases: (recordId: string) => readonly string[];
  readonly returnRefused: () => Promise<boolean>;
  readonly remoteRefused?: () => Promise<boolean>;
}

/** Native A's private graph and ordering owner. Construction alone changes no public send path. */
export class NativeCoordinator implements TailRouting {
  private readonly cells = new Map<SessionId, Cell>();
  private stopped = false;

  constructor(
    private readonly deps: {
      readonly ferrets: Pick<FerretsApi, 'get' | 'harness' | 'tailView' | 'tailSend'>;
      readonly ledger: SendLedger;
      /** Only a checked, first-touch-durable store is exposed by AttemptStores.open. */
      readonly open: (ferret: SessionId) => Promise<NativeStore>;
      readonly clock: Pick<Clock, 'now' | 'nowMs' | 'after' | 'sleep'>;
      readonly claude?: ClaudeChannel;
      readonly proofWindowMs: number;
      readonly prepareTyped?: (
        ferret: SessionId,
        entry: SendEntry,
      ) => Promise<{ readonly text: string; readonly matchWords: string }>;
      readonly mask?: (text: string) => Promise<string>;
      readonly resume: (ferret: SessionId, sendId: string) => Promise<SendResult | undefined>;
      readonly project: (ferret: SessionId, entry: SendEntry, context: ProjectionContext) => Promise<boolean>;
      readonly alias: (ferret: SessionId, proof: SendProof) => Promise<void>;
      readonly warn: (message: string) => void;
    },
  ) {}

  async offer(ferret: SessionId, row: LedgerRecord): Promise<SendResult | undefined> {
    // Main holds both the prose and its match text. Bound the whole encoded owner row before either durable writer
    // can shorten it; the carrier's existing budget also leaves room for the attempt's proof metadata.
    const bytes = Buffer.byteLength(JSON.stringify({ ...row, owner: 'tail' }), 'utf8');
    if (bytes > SEND_TEXT_MAX_BYTES) {
      const current = await attemptRead(async () => await this.deps.ferrets.get(ferret), this.deps.clock);
      if (current !== undefined && current.machine === undefined) return undefined;
      throw new SendRefused(
        `too long to send to ${current?.machine ?? 'the remote machine'}: ${Math.ceil(bytes / 1024)} KB, limit ${SEND_TEXT_MAX_BYTES / 1024} KB`,
      );
    }
    const view = this.deps.ferrets.tailView?.(ferret);
    const port = this.deps.ferrets.tailSend?.(ferret);
    const channel = await this.admit(ferret, row, view, port);
    if (channel === undefined)
      return (await this.mailboxAvailable(ferret)) ? undefined : await this.holdTail(ferret, row);
    const cell = this.cell(ferret);
    let graph: Graph;
    try {
      graph = await this.graph(ferret, cell);
    } catch {
      return (await this.mailboxAvailable(ferret)) ? undefined : await this.holdTail(ferret, row);
    }
    let held = await this.olderMissing(ferret, graph, row.sendId);
    if (!held && (await graph.store.get(row.sendId)) === undefined) {
      const full = this.refusal(graph, row, channel);
      if (full !== undefined) throw new SendRefused(full);
    }
    const accepted = await graph.ownership.accept(row, true);
    this.remember(cell, [accepted.record]);
    if (accepted.record.owner !== 'tail') {
      this.changed(ferret);
      return queued(ferret, row.sendId);
    }
    if (accepted.created) {
      try {
        const status = await this.sendEntry(ferret, graph, row, channel);
        held = status.state === 'held';
      } catch (error) {
        held = true;
        this.deps.warn(
          error instanceof AttemptStoreFull
            ? error.message
            : 'a committed Tail send is waiting for its attempt store; it was not handed again',
        );
      }
    }
    this.changed(ferret);
    if (held) return queued(ferret, row.sendId);
    return { ferret, sendId: row.sendId, disposition: 'sent', fate: 'accepted', path: row.path };
  }

  /**
   * The boot look runs before the Tail host is up. A message whose record was written while the daemon was down has its proof in the
   * window that host brings, and with nothing open no later work would read it: following the window once is what reads it. A ferret
   * that ended never gets a window, so the look is given up after {@link LATER_LOOKS} tries, each twice as far off.
   */
  private lookLater(ferret: SessionId, cell: Cell, tries = 0): void {
    if (cell.later !== undefined || cell.stopped || tries === LATER_LOOKS) return;
    cell.later = this.deps.clock.after(milliseconds(1_000 * 2 ** tries), () => {
      cell.later = undefined;
      if (this.deps.ferrets.tailView?.(ferret) === undefined) this.lookLater(ferret, cell, tries + 1);
      else void this.graph(ferret, cell).catch(() => this.lookLater(ferret, cell, tries + 1));
    });
  }

  readonly acceptMailbox: SendLedger['accept'] = async (ferret, row) => {
    const cell = this.cell(ferret);
    return await cell.serial.runExclusive(async () => {
      if (!(await this.mailboxAvailable(ferret)))
        throw new SendRefused('the remote Tail is not ready; this message cannot use the local send path');
      const rows = await this.deps.ledger.list(ferret);
      this.remember(cell, rows);
      const blocked = rows.some(prior => prior.owner === 'tail' && open(prior));
      return await this.deps.ledger.accept(
        ferret,
        blocked && row.path !== 'revive' ? { ...row, owner: 'mailbox', untyped: true } : row,
      );
    });
  };

  async afterMailboxAccept(ferret: SessionId, row: LedgerRecord): Promise<SendResult | undefined> {
    if (row.owner !== 'mailbox' || row.untyped !== true) return undefined;
    this.changed(ferret);
    return queued(ferret, row.sendId);
  }

  async trackerRows(ferret: SessionId, rows: readonly LedgerRecord[]): Promise<readonly LedgerRecord[]> {
    const hasTail = rows.some(row => row.owner === 'tail');
    const managed = rows.some(row => row.owner === 'mailbox' && row.untyped === true && open(row));
    if (!hasTail && !managed) return rows;
    const cell = this.cell(ferret);
    this.remember(cell, rows);
    let entries: readonly SendEntry[] = [];
    if (hasTail) {
      try {
        entries = (await (await this.graph(ferret, cell)).store.snapshot()).entries;
      } catch {
        /* An unavailable store grants no old-path delivery for its Tail rows. */
        if (rows.some(row => row.owner === 'tail' && row.fate === 'unaccounted')) this.lookLater(ferret, cell);
      }
    }
    this.changed(ferret);
    return orderedTrackerRows(rows, entries).map(row =>
      row.owner === 'mailbox' && row.untyped === true && open(row) ? { ...row, passive: true } : row,
    );
  }

  readonly proofs: TailRouting['proofs'] = async query => {
    if (!query.rows.some(row => row.owner === 'tail')) return undefined;
    const graph = await this.graph(query.ferret, this.cell(query.ferret));
    const snapshot = await graph.store.snapshot();
    const metadata = await attemptRead(async () => await this.deps.ferrets.get(query.ferret), this.deps.clock);
    if (metadata === undefined) throw new Error('the Tail proof owner is unavailable');
    return nativeProofGate(query, {
      records: graph.view.all(),
      entries: snapshot.entries,
      consumedRecords: snapshot.consumedRecords ?? [],
      wordsUntrusted: snapshot.wordsUntrusted,
      aliases: id => graph.session.aliases(id),
      harness: harnessFamily(metadata.harness) ?? metadata.harness,
      now: this.deps.clock.now(),
    });
  };

  /** Called after attempt-store writes, public phase changes, and the existing Tracker's boot read. */
  changed(ferret: SessionId): void {
    if (this.stopped) return;
    const cell = this.cell(ferret);
    cell.wanted = true;
    if (cell.timer !== undefined || cell.running !== undefined || cell.stopped) return;
    cell.timer = this.deps.clock.after(milliseconds(0), () => {
      cell.timer = undefined;
      this.start(ferret, cell);
    });
  }

  /** Public owned acts share the attempt's metadata lane; this callback performs no physical transport. */
  async inspect<T>(ferret: SessionId, sendId: string, work: (snapshot: OwnedSnapshot) => Promise<T>): Promise<T> {
    let store: NativeStore | undefined;
    try {
      store = await this.deps.open(ferret);
    } catch {
      /* No absent/prepared claim from an unreadable store. */
    }
    const cell = this.cell(ferret);
    return await cell.serial.runExclusive(async () => {
      const rows = await this.deps.ledger.list(ferret);
      this.remember(cell, rows);
      let entry: SendEntry | undefined;
      let checked = store !== undefined;
      try {
        entry = await store?.get(sendId);
      } catch {
        checked = false;
      }
      return await work({ row: rows.find(row => row.sendId === sendId), entry, checked });
    });
  }

  async admitRetry(ferret: SessionId, sendId: string): Promise<LedgerRecord> {
    return await this.inspect(ferret, sendId, async ({ row, entry }) => {
      if (
        row?.owner !== 'tail' ||
        (row.fate !== 'unaccounted' && !(row.fate === 'timed_out' && row.retryable === true)) ||
        (entry !== undefined && lastAttempt(entry)?.phase === 'proven')
      )
        throw new SendRefused('this send no longer grants an explicit new-id Retry');
      return row;
    });
  }

  forget(ferret: SessionId): void {
    const cell = this.cells.get(ferret);
    if (cell === undefined) return;
    cell.stopped = true;
    cell.timer?.();
    cell.later?.();
    void cell.graph?.then(
      graph => graph.session.dispose(),
      () => {},
    );
    this.cells.delete(ferret);
  }

  dispose(): void {
    this.stopped = true;
    for (const ferret of this.cells.keys()) this.forget(ferret);
  }

  private cell(ferret: SessionId): Cell {
    let cell = this.cells.get(ferret);
    if (cell === undefined) {
      cell = {
        serial: new KeyedSerialExecutor(),
        mailbox: new Set(),
        tail: new Set(),
        canonical: new Set(),
        publishing: new Set(),
        wanted: false,
        stopped: this.stopped,
        warned: false,
      };
      this.cells.set(ferret, cell);
    }
    return cell;
  }

  private remember(cell: Cell, rows: readonly LedgerRecord[]): void {
    for (const row of rows) {
      if (row.owner === 'mailbox' || (row.owner === undefined && cell.tail.has(row.sendId))) {
        cell.mailbox.add(row.sendId);
        cell.tail.delete(row.sendId);
      } else if (row.owner === 'tail' && !cell.mailbox.has(row.sendId)) cell.tail.add(row.sendId);
      if (row.owner === 'tail' && row.fate === 'delivered' && row.evidence !== undefined)
        cell.canonical.add(row.evidence.key);
    }
  }

  private async graph(ferret: SessionId, cell: Cell): Promise<Graph> {
    if (this.stopped || cell.stopped) throw new Error('the native send coordinator is stopped');
    if (cell.graph !== undefined) {
      const held = cell.graph;
      const prior = await held;
      if (cell.graph !== held) return await this.graph(ferret, cell);
      const view = this.deps.ferrets.tailView?.(ferret);
      if (view === undefined || view === prior.view) return prior;
      // A fully released detached window can be retired. A resumed source must be followed before another hand.
      prior.session.dispose();
      cell.graph = undefined;
    }
    const made = this.buildGraph(ferret, cell);
    cell.graph = made;
    try {
      return await made;
    } catch (error) {
      if (cell.graph === made) cell.graph = undefined;
      throw error;
    }
  }

  private async buildGraph(ferret: SessionId, cell: Cell): Promise<Graph> {
    const store = await this.deps.open(ferret);
    const view = this.deps.ferrets.tailView?.(ferret);
    const port = this.deps.ferrets.tailSend?.(ferret);
    if (view === undefined || port === undefined || cell.stopped) throw new Error('this ferret has no followed Tail');
    this.remember(cell, await this.deps.ledger.list(ferret));
    const local = async (): Promise<boolean> => await this.mailboxAvailable(ferret);
    const ownership = new SendOwnership({
      ferret,
      ledger: this.deps.ledger,
      attempts: store,
      serial: cell.serial,
      local,
      dispatchMailbox: async row => await this.resumeOrdered(ferret, row.sendId, store),
      wakeMailbox: () => this.changed(ferret),
      yieldToLoop: async () => await this.deps.clock.sleep(milliseconds(0)),
    });
    const prepareTyped = this.deps.prepareTyped;
    const pane =
      prepareTyped === undefined
        ? undefined
        : typedSession({
            ferret,
            ferrets: this.deps.ferrets,
            ledger: this.deps.ledger,
            store,
            clock: this.deps.clock,
            prepare: async entry => await prepareTyped(ferret, entry),
          });
    let session!: NativeSession;
    session = new NativeSession({
      view,
      port,
      store: nativeStoreView(store, sendId => cell.tail.has(sendId)),
      clock: this.deps.clock,
      serial: cell.serial,
      proofWindowMs: this.deps.proofWindowMs,
      ...(pane === undefined ? {} : { typed: pane.typed }),
      processIdentity:
        pane?.processIdentity ??
        (async () =>
          await attemptRead(
            async () => await (await this.deps.ferrets.harness?.(ferret))?.processIdentity?.(),
            this.deps.clock,
          )),
      beforeHand: async sendId => await ownership.beforeHand(sendId),
      warn: this.deps.warn,
      wantsAlias: proof => cell.canonical.has(proof.recordId) || cell.publishing.has(proof.recordId),
      alias: async proof => {
        if (cell.canonical.has(proof.recordId) || cell.publishing.has(proof.recordId))
          await this.deps.alias(ferret, proof);
      },
      project: async entry => {
        const recordId = lastAttempt(entry)?.recordId;
        if (recordId !== undefined) cell.publishing.add(recordId);
        try {
          const done = await this.deps.project(ferret, entry, {
            aliases: id => session.aliases(id),
            returnRefused: async () => await ownership.returnRefused(entry.sendId),
            remoteRefused: async () => {
              const current = await attemptRead(async () => await this.deps.ferrets.get(ferret), this.deps.clock);
              return current !== undefined && current.machine !== undefined;
            },
          });
          if (done && recordId !== undefined) cell.canonical.add(recordId);
          return done;
        } finally {
          if (recordId !== undefined) cell.publishing.delete(recordId);
        }
      },
    });
    try {
      await session.recover();
    } catch (error) {
      session.dispose();
      throw error;
    }
    if (cell.stopped) {
      session.dispose();
      throw new Error('the native send coordinator is stopped');
    }
    return { store, session, ownership, view, port };
  }

  private start(ferret: SessionId, cell: Cell): void {
    if (cell.stopped || this.stopped || cell.running !== undefined) return;
    cell.wanted = false;
    cell.running = this.drain(ferret, cell)
      .catch(() => {
        cell.wanted = true;
        if (!cell.warned) {
          cell.warned = true;
          this.deps.warn('a Tail-owned send remains held; its coordinator will retry without repeating a hand');
        }
      })
      .finally(() => {
        cell.running = undefined;
        if (cell.stopped || !cell.wanted) return;
        cell.timer = this.deps.clock.after(milliseconds(1000), () => {
          cell.timer = undefined;
          this.start(ferret, cell);
        });
      });
  }

  private async drain(ferret: SessionId, cell: Cell): Promise<void> {
    let rows = await this.deps.ledger.list(ferret);
    this.remember(cell, rows);
    const needsTail = rows.some(row => row.owner === 'tail' && open(row));
    const graph = needsTail ? await this.graph(ferret, cell) : undefined;
    // Nothing is open, but a late proof may have settled a send nobody could confirm: its public row is still owed. In a quiet
    // chat no other work wakes that publication, and the message would stay "not sure" although its proof is committed.
    if (!needsTail) (await cell.graph)?.session.changed();
    if (graph !== undefined) {
      graph.session.changed();
      await this.repairMissing(ferret, graph, rows);
      if (graph.port.up()) cell.hostDownSince = undefined;
      else cell.hostDownSince ??= this.deps.clock.nowMs();
      const hostDown = cell.hostDownSince !== undefined && this.deps.clock.nowMs() - cell.hostDownSince >= 15_000;
      await graph.ownership.movePrepared(hostDown);
      await graph.session.release();
      await graph.session.idle();
      rows = await this.deps.ledger.list(ferret);
      this.remember(cell, rows);
    }
    for (const row of rows) {
      if (cell.stopped) return;
      if (!open(row)) continue;
      if (row.owner === 'tail') {
        const entry = await graph?.store.get(row.sendId);
        const phase = entry === undefined ? undefined : lastAttempt(entry)?.phase;
        if (phase === undefined || phase === 'prepared' || phase === 'handed') {
          cell.wanted = true;
          break;
        }
      } else if (row.untyped === true) {
        if (row.owner !== 'mailbox') {
          cell.wanted = true;
          break;
        }
        if (!(await this.mailboxAvailable(ferret))) {
          cell.wanted = true;
          break;
        }
        await this.deps.resume(ferret, row.sendId);
        await this.deps.clock.sleep(milliseconds(0));
        const fresh = await this.deps.ledger.list(ferret);
        this.remember(cell, fresh);
        if (fresh.find(value => value.sendId === row.sendId)?.untyped === true) {
          cell.wanted = true;
          break;
        }
      }
    }
  }

  private async resumeOrdered(ferret: SessionId, sendId: string, store: NativeStore): Promise<void> {
    const rows = await this.deps.ledger.list(ferret);
    const at = rows.findIndex(row => row.sendId === sendId);
    if (at < 0) return;
    this.remember(this.cell(ferret), rows);
    for (const row of rows.slice(0, at)) {
      if (!open(row)) continue;
      if (row.owner !== 'tail') {
        if (row.untyped !== true) continue;
      } else {
        const entry = await store.get(row.sendId);
        const phase = entry === undefined ? undefined : lastAttempt(entry)?.phase;
        if (phase !== undefined && phase !== 'prepared' && phase !== 'handed') continue;
      }
      this.changed(ferret);
      return;
    }
    if (!(await this.mailboxAvailable(ferret))) return;
    await this.deps.resume(ferret, sendId);
  }

  /** Absence is usable only after the store's checked and durable open. M7 never executes a missing entry. */
  private async olderMissing(ferret: SessionId, graph: Graph, sendId: string): Promise<boolean> {
    for (const row of await this.deps.ledger.list(ferret)) {
      if (row.sendId === sendId) break;
      if (row.owner === 'tail' && open(row) && (await graph.store.get(row.sendId)) === undefined) return true;
    }
    return false;
  }

  private async repairMissing(ferret: SessionId, graph: Graph, rows: readonly LedgerRecord[]): Promise<void> {
    for (const row of rows) {
      if (row.owner !== 'tail' || !open(row) || (await graph.store.get(row.sendId)) !== undefined) continue;
      const channel = await this.admit(ferret, row, graph.view, graph.port);
      if (channel === undefined) {
        if (!(await graph.ownership.returnMissing(row.sendId))) {
          // The admission read may have raced settlement or a hand-back; only a still-open Tail row holds the line.
          const current = (await this.deps.ledger.list(ferret)).find(value => value.sendId === row.sendId);
          if (current?.owner === 'tail' && open(current)) break;
          continue;
        }
      } else {
        const full = this.refusal(graph, row, channel);
        if (full !== undefined) {
          // Keep newer missing rows unprepared too; older release/idle recovery still runs after this loop.
          this.deps.warn(full);
          break;
        }
        try {
          await this.sendEntry(ferret, graph, row, channel);
        } catch (error) {
          if (!(error instanceof AttemptStoreFull)) throw error;
          this.deps.warn(error.message);
          break;
        }
      }
      await this.deps.clock.sleep(milliseconds(0));
    }
  }

  private refusal(graph: Graph, row: LedgerRecord, channel: 'mcp-channel' | 'app-server' | 'typed') {
    const prepared = prepareEntry(
      {
        ...newEntry(row.sendId, row.message + (row.passiveBlock ?? ''), [channel]),
        // Masking changes the fingerprint's value, never its encoded size (64 hexadecimal characters).
        matchWords: wordKey(''),
      },
      this.deps.clock.now(),
    );
    return prepared.ok ? graph.store.refusal?.(encodedBytes(prepared.value)) : undefined;
  }

  private async sendEntry(
    ferret: SessionId,
    graph: Graph,
    row: LedgerRecord,
    channel: 'mcp-channel' | 'app-server' | 'typed',
  ) {
    const text = row.message + (row.passiveBlock ?? '');
    const mask = this.deps.mask;
    const masked = mask === undefined ? text : await attemptRead(async () => await mask(text), this.deps.clock);
    if (masked === undefined) throw new Error('the outbound fingerprint could not be prepared');
    // Every caller accepts its row first. Older rows are already in the ledger before newer ones, so no newer
    // acceptance can overtake this check. Enforce FIFO here, at the one prepared-entry writer, for every caller.
    if (await this.olderMissing(ferret, graph, row.sendId))
      return { sendId: row.sendId, state: 'held' as const, attempts: [] };
    return await graph.session.send({ sendId: row.sendId, text, channel, matchWords: wordKey(masked) });
  }

  private async admit(
    ferret: SessionId,
    row: LedgerRecord,
    view: FerretTailView | undefined,
    port: TailSendAccess | undefined,
  ) {
    return await attemptRead(async () => {
      const bound = await this.deps.ferrets.harness?.(ferret);
      let launch: Promise<ChannelKind | undefined> | undefined;
      const harness =
        bound === undefined
          ? undefined
          : {
              ...bound,
              deliveryChannel: async () => {
                launch ??= readDeliveryChannel(bound, this.deps.clock);
                return await launch;
              },
            };
      const native = await nativeAdmission({
        ferret,
        row,
        view,
        port,
        harness,
        clock: this.deps.clock,
        ...(this.deps.claude === undefined ? {} : { claude: this.deps.claude }),
      });
      if (native !== undefined || this.deps.prepareTyped === undefined) return native;
      const metadata = await this.deps.ferrets.get(ferret);
      const family = metadata === undefined ? undefined : harnessFamily(metadata.harness);
      return await typedAdmission({
        row,
        view,
        port,
        harness,
        clock: this.deps.clock,
        family,
        launch: family === 'codex' ? await harness?.deliveryChannel() : undefined,
      });
    }, this.deps.clock);
  }

  private async mailboxAvailable(ferret: SessionId): Promise<boolean> {
    const current = await attemptRead(async () => await this.deps.ferrets.get(ferret), this.deps.clock);
    return current !== undefined && current.machine === undefined;
  }

  private async holdTail(ferret: SessionId, row: LedgerRecord): Promise<SendResult> {
    const cell = this.cell(ferret);
    const accepted = await cell.serial.runExclusive(
      async () => await this.deps.ledger.accept(ferret, { ...row, owner: 'tail' }),
    );
    this.remember(cell, [accepted.record]);
    this.changed(ferret);
    return queued(ferret, row.sendId);
  }
}
