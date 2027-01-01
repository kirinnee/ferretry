import type { KnownTerminal } from '../../lib/terminal/hand.ts';
import type { WorktreeGuard } from '../../lib/terminal/worktree-guard.ts';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import { isAbsolute, resolve } from 'node:path';
import type {
  CloseFinishedTerminalsResponse,
  SurfaceOpener,
  TerminalHolder,
  TerminalHoldersView,
  TerminalListView,
  TerminalSize,
  TerminalView,
} from '../../../contract/index.ts';
import { terminalInUse } from '../../lib/terminal/in-use.ts';
import { describeCapacity, groupTerminalHolders, isReclaimable } from '../../lib/terminal/holders.ts';
import type {
  BridgePane,
  TerminalClock,
  TerminalCloseTrigger,
  TerminalIdSource,
  TerminalOwnerDirectory,
  TerminalOwnerStanding,
  TerminalRecord,
  TerminalRuntimePort,
  TerminalSession,
  TerminalSessionResolver,
} from '../../lib/terminal/contracts.ts';
import {
  DEFAULT_TERMINAL_SIZE,
  idleDeadline,
  nextTerminalTitle,
  normalizeTerminalSize,
  normalizeTerminalTitle,
  onTold,
} from '../../lib/terminal/policy.ts';
import type { TerminalCapture } from '../../lib/terminal/redraw.ts';

export class TerminalServiceError extends Error {
  constructor(
    readonly code: 'not_found' | 'capacity' | 'bad_request' | 'conflict',
    message: string,
  ) {
    super(message);
    this.name = 'TerminalServiceError';
  }
}

export interface TerminalServiceOptions {
  readonly worktrees?: WorktreeGuard;
  readonly maximumPerSession?: number;
  readonly maximumGlobal?: number;
  readonly idleTimeoutMs?: number;
  /**
   * Whether a folder exists, for a terminal opened somewhere other than the session's own folder.
   * tmux silently starts a shell in the daemon's own directory when asked for one that does not
   * exist, so the folder is checked here rather than trusted. Without it, such a request is refused.
   */
  readonly isDirectory?: (path: string) => Promise<boolean>;
  /**
   * Whether each terminal's owner is still a live ferret. Without it every owner is taken to be live,
   * which can only ever keep a terminal open — never close one a person might still be using.
   */
  readonly owners?: TerminalOwnerDirectory;
  /** Told, once per owner, when its terminals were closed for being finished: the audit line. */
  readonly onClosed?: (holder: TerminalHolder, trigger: TerminalCloseTrigger) => Promise<void>;
  /**
   * Who is driving each of an owner's terminals right now, by terminal id (the name an agent shows as). Without it no
   * terminal is ever "in use" by a ferret; a foreground job still is.
   */
  readonly driving?: (ownerId: string) => Promise<ReadonlyMap<string, string>>;
  /** Told once when a terminal ended for good (it exited, or was closed), so the app can drop its tab and stop reconnecting. */
  readonly onEnded?: (ownerId: string, terminalId: string) => void;
}

/** The wire's idle deadline: present only while no viewer is attached. */
function idleDeadlineOf(lastActivityAtMs: number, viewers: number, idleTimeoutMs: number): { idleDeadline?: Instant } {
  const deadline = idleDeadline(lastActivityAtMs, viewers, idleTimeoutMs);
  return deadline === undefined ? {} : { idleDeadline: instantFromEpochMs(deadline) };
}

function key(ownerId: string, terminalId: string): string {
  return `${ownerId}\n${terminalId}`;
}

/** How many ended terminals are remembered. */
const GONE_KEPT = 200;

/** Stateful lifecycle adapter; terminal process and session authority are injected ports. */
export class ManagedTerminalService {
  private readonly records = new Map<string, TerminalRecord>();
  /** Who opened the terminals that ended lately, oldest first: a start can outlive the terminal it was typed in. */
  private readonly gone = new Map<string, KnownTerminal>();
  private creating: Promise<unknown> = Promise.resolve();
  private readonly maximumPerSession: number;
  private readonly maximumGlobal: number;
  private readonly idleTimeoutMs: number;
  private readonly isDirectory: ((path: string) => Promise<boolean>) | undefined;
  private readonly owners: TerminalOwnerDirectory | undefined;
  private readonly worktrees: WorktreeGuard | undefined;
  private readonly onClosed: TerminalServiceOptions['onClosed'];
  private readonly driving: TerminalServiceOptions['driving'];
  private readonly onEnded: TerminalServiceOptions['onEnded'];
  /** How many viewer streams are attached to each terminal, by owner and id. */
  private readonly viewers = new Map<string, number>();
  /** Counts every open and close this service decides, so a listing can tell what changed while it ran. */
  private lifecycle = 0;
  /** Listings in flight, the number handed to the latest, and the latest one applied (see `refresh`). */
  private listings = 0;
  private issued = 0;
  private applied = 0;
  /** While a listing is in flight: the lifecycle count at which each terminal was last opened or closed here. */
  private readonly touched = new Map<string, number>();

  constructor(
    private readonly runtime: TerminalRuntimePort,
    private readonly sessions: TerminalSessionResolver,
    private readonly clock: TerminalClock,
    private readonly ids: TerminalIdSource,
    options: TerminalServiceOptions = {},
  ) {
    this.maximumPerSession = options.maximumPerSession ?? 6;
    this.maximumGlobal = options.maximumGlobal ?? 24;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 60 * 60_000;
    this.isDirectory = options.isDirectory;
    this.owners = options.owners;
    this.onClosed = options.onClosed;
    this.driving = options.driving;
    this.onEnded = options.onEnded;
    this.worktrees = options.worktrees;
  }

  private async session(reference: string): Promise<TerminalSession> {
    const session = await this.sessions.resolve(reference);
    if (!session || !session.cwd.startsWith('/'))
      throw new TerminalServiceError('not_found', 'terminal session not found');
    return session;
  }

  /** Notes that a terminal's presence in the map was just decided by this service (opened or closed), not by a listing. */
  private touch(recordKey: string): void {
    this.lifecycle += 1;
    if (this.listings > 0) this.touched.set(recordKey, this.lifecycle);
  }

  private open(record: TerminalRecord): void {
    const recordKey = key(record.ownerId, record.id);
    this.records.set(recordKey, record);
    this.touch(recordKey);
  }

  /** Removes a terminal this service closed; answers whether it was still there to remove. */
  private drop(recordKey: string): boolean {
    const had = this.forgetRecord(recordKey);
    this.touch(recordKey);
    return had;
  }

  /** Takes a terminal out of the map and keeps who opened it. */
  private forgetRecord(recordKey: string): boolean {
    const record = this.records.get(recordKey);
    if (record === undefined) return false;
    this.records.delete(recordKey);
    this.gone.set(recordKey, { live: false, ...(record.openedBy === undefined ? {} : { openedBy: record.openedBy }) });
    const oldest = this.gone.keys().next().value;
    if (this.gone.size > GONE_KEPT && oldest !== undefined) this.gone.delete(oldest);
    return true;
  }

  /** Who opened this terminal and whether it still runs; `undefined` for one this daemon never saw. */
  async known(ownerId: string, terminalId: string): Promise<KnownTerminal | undefined> {
    await this.refresh();
    const recordKey = key(ownerId, terminalId);
    const record = this.records.get(recordKey);
    if (record === undefined) return this.gone.get(recordKey);
    return { live: true, ...(record.openedBy === undefined ? {} : { openedBy: record.openedBy }) };
  }

  /**
   * Brings the map up to a tmux listing — without letting the listing overrule a decision made while it was running.
   *
   * The listing is an await, so by the time it answers the map may have moved on: a terminal opened since is not in it
   * (it would read as "the shell exited": `closed` published for a live terminal, its viewers forgotten), and one
   * closed since still is (it would come back). So a terminal opened or closed after the listing began keeps what the
   * service decided, and a listing older than one already applied is dropped, so two overlapping refreshes can never
   * apply out of order.
   */
  private async refresh(): Promise<void> {
    const began = this.lifecycle;
    this.issued += 1;
    const ticket = this.issued;
    this.listings += 1;
    try {
      const records = await this.runtime.list();
      if (ticket < this.applied) return;
      this.applied = ticket;
      const decidedSince = (recordKey: string) => (this.touched.get(recordKey) ?? 0) > began;
      const listed = new Map(records.map(record => [key(record.ownerId, record.id), record] as const));
      // A terminal the map had and this listing lacks ended behind the service's back: its shell exited. One this
      // service closed itself left the map first, so it is announced where it was closed and never here as well.
      const gone = [...this.records.keys()].filter(recordKey => !listed.has(recordKey) && !decidedSince(recordKey));
      for (const recordKey of gone) this.forgetRecord(recordKey);
      for (const [recordKey, record] of listed) if (!decidedSince(recordKey)) this.records.set(recordKey, record);
      for (const recordKey of gone) this.announceEnded(recordKey);
    } finally {
      this.listings -= 1;
      if (this.listings === 0) this.touched.clear();
    }
  }

  private announceEnded(recordKey: string): void {
    this.viewers.delete(recordKey);
    const [ownerId = '', terminalId = ''] = recordKey.split('\n');
    this.onEnded?.(ownerId, terminalId);
  }

  /** Whether the terminal is gone now (asked afresh). A listing that fails says nothing: it is not taken to have ended. */
  async ended(sessionReference: string, terminalId: string): Promise<boolean> {
    try {
      const session = await this.session(sessionReference);
      await this.refresh();
      return !this.records.has(key(session.id, terminalId));
    } catch {
      return false;
    }
  }

  /**
   * Counts one more viewer stream on a terminal; the returned function counts it off again, once. Never throws: a
   * stream for a session or terminal that is not there simply counts nothing, and its own open reports why.
   */
  async attachViewer(sessionReference: string, terminalId: string): Promise<() => void> {
    const session = await this.session(sessionReference).catch(() => undefined);
    if (session === undefined) return () => undefined;
    const viewer = key(session.id, terminalId);
    this.viewers.set(viewer, (this.viewers.get(viewer) ?? 0) + 1);
    let attached = true;
    return () => {
      if (!attached) return;
      attached = false;
      const left = (this.viewers.get(viewer) ?? 1) - 1;
      if (left > 0) this.viewers.set(viewer, left);
      else this.viewers.delete(viewer);
    };
  }

  private view(record: TerminalRecord, driving?: string): TerminalView {
    const viewers = this.viewers.get(key(record.ownerId, record.id)) ?? 0;
    const inUse = terminalInUse(driving, record.foreground);
    return {
      id: record.id,
      sessionId: record.ownerId,
      title: record.title,
      state: 'running',
      cols: record.cols,
      rows: record.rows,
      viewers,
      ...(inUse === undefined ? {} : { inUse }),
      // Spread rather than assigned: `openedBy: undefined` is a present key with
      // no value, and the wire's "unrecorded" is an ABSENT key.
      ...(record.openedBy === undefined ? {} : { openedBy: record.openedBy }),
      ...(record.name === undefined ? {} : { name: record.name }),
      createdAt: instantFromEpochMs(record.createdAtMs),
      lastActivityAt: instantFromEpochMs(record.lastActivityAtMs),
      // Valid only with nobody attached (the wire's rule): a watched terminal has no idle clock running.
      ...idleDeadlineOf(record.lastActivityAtMs, viewers, this.idleTimeoutMs),
    };
  }

  private async record(sessionReference: string, terminalId: string): Promise<TerminalRecord> {
    const session = await this.session(sessionReference);
    await this.refresh();
    const record = this.records.get(key(session.id, terminalId));
    if (!record) throw new TerminalServiceError('not_found', 'terminal not found');
    return record;
  }

  /**
   * The record a live stream's write or capture acts on, WITHOUT re-listing tmux when it is known.
   *
   * `record` lists every tmux session before it answers, which is right for a route a person calls
   * once and wrong for a stream that calls it on every keystroke and every poll: it was a whole extra
   * `tmux` process in front of each echo. A terminal this service closed is gone from the map and
   * falls through to `record`, which refreshes and refuses it — so a stream still cannot outlive the
   * lifecycle — and one that died behind the service's back fails its tmux command instead, which ends
   * the stream the same way. The session is still resolved every time: that is where a deleted session
   * stops its terminals.
   */
  private async liveRecord(sessionReference: string, terminalId: string): Promise<TerminalRecord> {
    const session = await this.session(sessionReference);
    return this.records.get(key(session.id, terminalId)) ?? (await this.record(sessionReference, terminalId));
  }

  async list(sessionReference: string): Promise<TerminalListView> {
    const session = await this.session(sessionReference);
    await this.refresh();
    const driving = await this.driving?.(session.id).catch(() => undefined);
    const terminals = [...this.records.values()]
      .filter(record => record.ownerId === session.id)
      .toSorted((left, right) => left.createdAtMs - right.createdAtMs)
      .map(record => this.view(record, driving?.get(record.id)));
    return {
      sessionId: session.id,
      terminals,
      limits: {
        perSession: this.maximumPerSession,
        global: this.maximumGlobal,
        runningGlobal: this.records.size,
        idleTimeoutSeconds: Math.round(this.idleTimeoutMs / 1_000),
        scrollbackLines: 5_000,
      },
    };
  }

  async create(
    sessionReference: string,
    input: {
      readonly title?: unknown;
      readonly cols?: number;
      readonly rows?: number;
      /**
       * Already DERIVED by the caller from the credential that authenticated the
       * request — this service never sees a request body, so it cannot decide
       * ownership itself and must not appear to. Absent means the caller could
       * attest nothing.
       */
      readonly openedBy?: SurfaceOpener;
      /** Unique within the session; the protocol's `SurfaceNameSchema` already checked its shape. */
      readonly name?: string;
      /** Where the shell starts: absolute, or relative to the session's own folder. */
      readonly folder?: string;
      /** A terminal on another computer. Never from a request: only {@link TerminalsApi.bridge} passes one. */
      readonly bridge?: BridgePane;
    } = {},
  ): Promise<TerminalView> {
    // ONE CREATE AT A TIME. The name and capacity checks below read the listing and then await the
    // runtime, so two opens racing for one name would both pass and leave two `dev` terminals.
    return await this.inTurn(async () => await this.createNow(sessionReference, input));
  }

  /** Runs `work` after every earlier create or reclaim has settled, so none reads a listing another is about to change. */
  private async inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.creating.then(work);
    this.creating = turn.catch(() => undefined);
    return await turn;
  }

  private async createNow(
    sessionReference: string,
    input: Parameters<ManagedTerminalService['create']>[1] & object,
  ): Promise<TerminalView> {
    const session = await this.session(sessionReference);
    await this.refresh();
    const owned = [...this.records.values()].filter(record => record.ownerId === session.id);
    if (input.name !== undefined && owned.some(record => record.name === input.name))
      throw new TerminalServiceError('conflict', `this session already has a terminal named ${input.name}`);
    const cwd = await this.folder(session.cwd, input.folder);
    if (owned.length >= this.maximumPerSession)
      throw new TerminalServiceError('capacity', 'terminal capacity reached for this session');
    if (this.records.size >= this.maximumGlobal)
      throw new TerminalServiceError(
        'capacity',
        describeCapacity(this.records.size, await this.holdersOf([...this.records.values()]).catch(() => [])),
      );
    const size = normalizeTerminalSize(
      input.cols ?? DEFAULT_TERMINAL_SIZE.cols,
      input.rows ?? DEFAULT_TERMINAL_SIZE.rows,
    );
    const title =
      input.title === undefined
        ? nextTerminalTitle(
            owned.map(record => record.title),
            this.maximumPerSession,
          )
        : normalizeTerminalTitle(onTold(input.title, input.bridge?.on));
    const create = async () =>
      await this.runtime.create({
        ownerId: session.id,
        id: this.ids.next(),
        title,
        cwd,
        size,
        ...(input.openedBy === undefined ? {} : { openedBy: input.openedBy }),
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.bridge === undefined ? {} : { bridge: input.bridge }),
      });
    const record =
      this.worktrees === undefined
        ? await create()
        : await this.worktrees.launch(
            cwd,
            () => {
              throw new TerminalServiceError('conflict', 'this checkout is being removed');
            },
            create,
          );
    this.open(record);
    return this.view(record);
  }

  /** The folder a new shell starts in, proved to exist. */
  private async folder(sessionCwd: string, folder: string | undefined): Promise<string> {
    if (folder === undefined) return sessionCwd;
    const path = isAbsolute(folder) ? resolve(folder) : resolve(sessionCwd, folder);
    if (this.isDirectory === undefined || !(await this.isDirectory(path)))
      throw new TerminalServiceError('bad_request', `there is no folder ${path} to open a terminal in`);
    return path;
  }

  async get(sessionReference: string, terminalId: string): Promise<TerminalView> {
    const record = await this.record(sessionReference, terminalId);
    return this.view(record, (await this.driving?.(record.ownerId).catch(() => undefined))?.get(record.id));
  }

  async rename(sessionReference: string, terminalId: string, title: unknown): Promise<TerminalView> {
    const record = await this.record(sessionReference, terminalId);
    // A new name never hides that it stands on another computer.
    const normalized = normalizeTerminalTitle(onTold(title, record.on));
    await this.runtime.rename(record, normalized);
    const updated = { ...record, title: normalized };
    this.records.set(key(updated.ownerId, updated.id), updated);
    return this.view(updated);
  }

  async resize(sessionReference: string, terminalId: string, cols: number, rows: number): Promise<TerminalSize> {
    const record = await this.record(sessionReference, terminalId);
    const size = normalizeTerminalSize(cols, rows);
    await this.runtime.resize(record, size);
    this.records.set(key(record.ownerId, record.id), { ...record, ...size, lastActivityAtMs: this.clock.now() });
    return size;
  }

  async write(sessionReference: string, terminalId: string, bytes: Uint8Array): Promise<void> {
    const record = await this.liveRecord(sessionReference, terminalId);
    await this.runtime.write(record, bytes);
    this.records.set(key(record.ownerId, record.id), { ...record, lastActivityAtMs: this.clock.now() });
  }

  async capture(sessionReference: string, terminalId: string, historyLines: number): Promise<TerminalCapture> {
    return await this.runtime.capture(await this.liveRecord(sessionReference, terminalId), historyLines);
  }

  async text(sessionReference: string, terminalId: string, lines: number): Promise<string> {
    return await this.runtime.text(await this.record(sessionReference, terminalId), lines);
  }

  async foreground(sessionReference: string, terminalId: string): Promise<string> {
    return await this.runtime.foreground(await this.record(sessionReference, terminalId));
  }

  /** Every owner's standing, asked once per owner. An owner the directory cannot place is live. */
  private async standings(records: readonly TerminalRecord[]): Promise<ReadonlyMap<string, TerminalOwnerStanding>> {
    const known = new Map<string, TerminalOwnerStanding>();
    if (this.owners === undefined) return known;
    for (const ownerId of new Set(records.map(record => record.ownerId)))
      known.set(ownerId, await this.owners.standing(ownerId));
    return known;
  }

  private async holdersOf(records: readonly TerminalRecord[]): Promise<TerminalHolder[]> {
    return groupTerminalHolders(records, await this.standings(records));
  }

  /** Every live pane's canonical current folder. Failure is unknown occupancy, never no shells. */
  async roots(): Promise<readonly string[]> {
    return await this.runtime.roots();
  }

  /** Who holds the open terminals, across every session. */
  async holders(): Promise<TerminalHoldersView> {
    await this.refresh();
    const records = [...this.records.values()];
    return { limit: this.maximumGlobal, open: records.length, holders: await this.holdersOf(records) };
  }

  /**
   * Closes every terminal whose owner is finished or gone, and tells `onClosed` which owners lost how many.
   *
   * A terminal is a tmux session of its own, so it outlives the ferret that opened it unless something
   * ends it; this is that something. A kill tmux refuses is counted, not thrown: the rest still close and
   * the next sweep tries again.
   */
  async closeFinished(trigger: TerminalCloseTrigger): Promise<CloseFinishedTerminalsResponse> {
    return await this.inTurn(async () => {
      await this.refresh();
      const records = [...this.records.values()];
      const standings = await this.standings(records);
      const closedBy = new Map<string, number>();
      let failed = 0;
      for (const record of records) {
        const standing = standings.get(record.ownerId);
        if (standing === undefined || !isReclaimable(standing.standing)) continue;
        try {
          await this.runtime.kill(record);
          if (this.drop(key(record.ownerId, record.id))) this.announceEnded(key(record.ownerId, record.id));
          closedBy.set(record.ownerId, (closedBy.get(record.ownerId) ?? 0) + 1);
        } catch {
          failed += 1;
        }
      }
      const holders = groupTerminalHolders(
        records.filter(record => closedBy.has(record.ownerId)),
        standings,
      ).map(holder => ({ ...holder, count: closedBy.get(holder.sessionId) ?? 0 }));
      for (const holder of holders) await this.onClosed?.(holder, trigger).catch(() => undefined);
      return { closed: [...closedBy.values()].reduce((sum, count) => sum + count, 0), failed, holders };
    });
  }

  async close(sessionReference: string, terminalId: string): Promise<void> {
    const record = await this.record(sessionReference, terminalId);
    await this.runtime.kill(record);
    if (this.drop(key(record.ownerId, record.id))) this.announceEnded(key(record.ownerId, record.id));
  }
}
