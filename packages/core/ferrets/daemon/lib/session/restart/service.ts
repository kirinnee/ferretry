/**
 * Restarting ferrets whose instructions are out of date (docs/launch-settings.md, "Restarting ferrets whose
 * instructions are out of date").
 *
 * A restart is the same-login move with the conversation resumed — `RestartPorts.restart` — and it is
 * NEVER forced past the in-flight inventory. So a ferret that is busy is not restarted: it is QUEUED, and
 * restarted by {@link RestartService.drain} at its next idle moment (its turn is yours, or it declared a wait),
 * once the inventory also agrees. The queue is durable, so a daemon restart does not lose it.
 *
 * Total on the failure path of one ferret: a ferret whose restart fails does not stop the others.
 *
 * THE DRAIN IS CHEAP, because it runs on a short tick for as long as the daemon does. The queue is held in
 * memory once it has been read (every write goes through this service), so an empty queue costs no read at
 * all; a pass looks up only the ferrets that are queued, never the whole fleet; and a ferret the inventory
 * refused is not asked again on every tick — that is a whole move preflight, a transcript read included —
 * but after a backoff, or as soon as its turn moves. Before 4.114 one entry stuck behind a long-running
 * child made every tick read, parse and project all ~500 sessions on the box and stalled its loop.
 */

import type { OutdatedReason } from '../../../../contract/index.ts';
import {
  AGENT_ORIGIN,
  type LaunchOrigin,
  type RestartQueued,
  type RestartQueueEntry,
  type RestartQueueReason,
  type RestartRequest,
  type RestartResult,
  type RestartStatus,
} from '../../../../contract/index.ts';

/** One ferret as the restart sees it. */
export interface RestartSubject {
  readonly id: string;
  readonly name?: string | undefined;
  /** A live process a restart could replace; a finished or stopped ferret is not restarted. */
  readonly running: boolean;
  /** At a your-turn or in a declared wait: the only moments a restart is attempted. */
  readonly idle: boolean;
  /**
   * What the in-flight gate reads of the ferret's own record, as one comparable value. A refused restart is
   * retried at once when it changes, and only after a backoff while it does not.
   */
  readonly revision?: string | undefined;
}

/**
 * The ONE sentence a refused restart is queued with. It is fixed text: nothing a port knows about the work in flight
 * (a path, a command, a name) is ever interpolated into it, so the queued detail shows nobody anything but this.
 */
export const RESTART_BUSY_DETAIL = 'A restart now would lose work that is still in flight.';

/** Thrown by {@link RestartPorts.restart} when the in-flight inventory refuses: work a restart would lose. */
export class RestartBusy extends Error {
  constructor() {
    super(RESTART_BUSY_DETAIL);
    this.name = 'RestartBusy';
  }
}

/**
 * The ONE sentence a blocked restart is queued with (the same fixed-text rule as {@link RESTART_BUSY_DETAIL}). Why it is
 * blocked, in the launch's own words, is journalled on the ferret once (`session.restart_blocked`), never queued.
 */
export const RESTART_BLOCKED_DETAIL =
  'Its runtime cannot start now (a login may need sign-in); it keeps running as it is, and the restart is tried again.';

/**
 * Thrown by {@link RestartPorts.restart} when the relaunch was refused BEFORE the old harness was stopped (its runtime
 * cannot start: a login that needs sign-in, a runtime switched off): the ferret runs on, untouched, and the restart is
 * kept to try again. `reason` is the launch's refusal sentence.
 */
export class RestartBlocked extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'RestartBlocked';
  }
}

export interface RestartPorts {
  /** Every ferret: for a person's request, which may name any of them. */
  subjects(): Promise<readonly RestartSubject[]>;
  /** One ferret, or `undefined` when it is gone: all the drain ever reads. */
  subject(id: string): Promise<RestartSubject | undefined>;
  /** Why this ferret truly needs a restart (a harness upgrade, a launch setting the person changed), read fresh — empty when it does not. */
  outdated(id: string): Promise<readonly OutdatedReason[]>;
  /**
   * The same-login resume move, without force. Throws {@link RestartBusy} when the inventory refuses, and
   * {@link RestartBlocked} when the runtime cannot start (checked before the old harness is stopped, which it then is not).
   */
  restart(id: string, origin: LaunchOrigin, requestedBy?: string): Promise<void>;
  /** Journals that a queued restart gave up, so the ferret's history says why. */
  gaveUp(id: string, reason: string): Promise<void>;
  /** Journals, once per wait, that a restart is blocked and why (`session.restart_blocked`), so the owner can act. */
  blocked(id: string, reason: string): Promise<void>;
  readonly queue: {
    load(): Promise<readonly RestartQueueEntry[]>;
    save(entries: readonly RestartQueueEntry[]): Promise<void>;
  };
  now(): string;
}

/** How many answered requests are remembered, so a retried POST is answered, not run again. */
const REMEMBERED_REQUESTS = 64;

/** The first wait after the inventory refuses a queued restart; it doubles with each refusal of the same record. */
export const RESTART_RETRY_BASE_MS = 10_000;
/** The longest a refused restart waits while nothing about the ferret changes. */
export const RESTART_RETRY_CAP_MS = 120_000;

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** When a refused restart may be asked again, and of which record. */
interface RetryAfter {
  readonly revision: string | undefined;
  readonly refusals: number;
  readonly atMs: number;
}

export class RestartService {
  /** Kept from the moment a request is taken, so the same id sent twice at once runs once too. */
  readonly #remembered = new Map<string, Promise<RestartResult>>();
  /** The queue as it was last read or written; `undefined` until the first read. */
  #queue: readonly RestartQueueEntry[] | undefined;
  readonly #retries = new Map<string, RetryAfter>();
  #draining: Promise<void> | undefined;
  /** Serialises every read-modify-write of the queue. */
  #chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly ports: RestartPorts) {}

  #locked<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#chain.then(work, work);
    this.#chain = next.catch(() => undefined);
    return next;
  }

  async #entries(): Promise<readonly RestartQueueEntry[]> {
    this.#queue ??= await this.ports.queue.load();
    return this.#queue;
  }

  /** Writes the queue only when it changed: a pass that kept everything as it was writes nothing. */
  async #save(entries: readonly RestartQueueEntry[]): Promise<void> {
    const before = await this.#entries();
    if (JSON.stringify(before) === JSON.stringify(entries)) return;
    await this.ports.queue.save(entries);
    this.#queue = entries;
    for (const id of this.#retries.keys()) if (!entries.some(entry => entry.id === id)) this.#retries.delete(id);
  }

  #nowMs(): number {
    return Date.parse(this.ports.now());
  }

  /** Only the waiting restarts, from the queue held in memory: no ferret is read (unlike {@link status}, which asks each one if it is outdated). */
  async waiting(): Promise<readonly RestartQueueEntry[]> {
    return [...(await this.#entries())];
  }

  /** Every outdated running ferret and every waiting restart. */
  async status(): Promise<RestartStatus> {
    const subjects = await this.ports.subjects();
    const outdated: RestartStatus['outdated'][number][] = [];
    for (const subject of subjects.filter(candidate => candidate.running)) {
      const reasons = await this.ports.outdated(subject.id).catch(() => []);
      if (reasons.length > 0) outdated.push({ id: subject.id, ...named(subject), reasons: [...reasons] });
    }
    return { outdated, queued: [...(await this.#entries())] };
  }

  /** Clears the queue; answers how many entries it held. */
  async cancel(): Promise<{ readonly cancelled: number }> {
    return await this.#locked(async () => {
      const entries = await this.#entries();
      await this.#save([]);
      return { cancelled: entries.length };
    });
  }

  /** Restarts what can be restarted now and queues the rest; the same request id answers the same result. */
  async restart(
    request: RestartRequest,
    origin: LaunchOrigin,
    requestId?: string,
    requestedBy?: string,
  ): Promise<RestartResult> {
    const known = requestId === undefined ? undefined : this.#remembered.get(requestId);
    if (known !== undefined) return await known;
    const result = this.#locked(async () => await this.#run(request, origin, requestedBy));
    if (requestId === undefined) return await result;
    this.#remembered.set(requestId, result);
    const oldest = this.#remembered.keys().next();
    if (this.#remembered.size > REMEMBERED_REQUESTS && !oldest.done) this.#remembered.delete(oldest.value);
    try {
      return await result;
    } catch (error) {
      // One that failed did nothing to remember: the same id may ask again.
      this.#remembered.delete(requestId);
      throw error;
    }
  }

  async #run(request: RestartRequest, origin: LaunchOrigin, requestedBy?: string): Promise<RestartResult> {
    const subjects = await this.ports.subjects();
    const byId = new Map(subjects.map(subject => [subject.id, subject]));
    const restarted: RestartResult['restarted'][number][] = [];
    const queued: RestartQueued[] = [];
    const skipped: RestartResult['skipped'][number][] = [];
    const failed: RestartResult['failed'][number][] = [];
    const waiting = new Map((await this.#entries()).map(entry => [entry.id, entry]));

    const targets: RestartSubject[] = [];
    if (request.scope === 'ids') {
      for (const reference of request.ids ?? []) {
        const subject = byId.get(reference) ?? byName(subjects, reference);
        if (subject === undefined) skipped.push({ id: reference, reason: 'not-found' });
        else if (!subject.running) skipped.push({ id: subject.id, ...named(subject), reason: 'not-running' });
        else if (!targets.includes(subject)) targets.push(subject);
      }
    } else {
      for (const subject of subjects.filter(candidate => candidate.running)) {
        if (request.scope === 'all' || (await this.ports.outdated(subject.id).catch(() => [])).length > 0)
          targets.push(subject);
      }
    }

    for (const subject of targets) {
      // A person asking again starts the ferret's backoff over: the drain may try it at its next tick.
      this.#retries.delete(subject.id);
      // read-scoped: none — only RestartBusy's and RestartBlocked's fixed sentences are queued, nothing interpolated
      const wait = (reason: RestartQueueReason): void => {
        queued.push({
          id: subject.id,
          ...named(subject),
          reason,
          ...(reason === 'in-flight' ? { detail: RESTART_BUSY_DETAIL } : {}),
          ...(reason === 'blocked' ? { detail: RESTART_BLOCKED_DETAIL } : {}),
        });
        waiting.set(subject.id, {
          id: subject.id,
          ...named(subject),
          since: waiting.get(subject.id)?.since ?? this.ports.now(),
          reason,
          onlyIfOutdated: request.scope === 'outdated',
          origin,
          ...(requestedBy === undefined ? {} : { requestedBy }),
        });
      };
      if (subject.id === request.caller) wait('own-session');
      else if (!subject.idle && request.when !== 'now') wait('mid-turn');
      else {
        try {
          await this.ports.restart(subject.id, origin, requestedBy);
          restarted.push({ id: subject.id, ...named(subject) });
          waiting.delete(subject.id);
        } catch (error) {
          if (error instanceof RestartBusy) wait('in-flight');
          else if (error instanceof RestartBlocked) {
            // Said once per wait: a ferret already waiting blocked was told before.
            if (waiting.get(subject.id)?.reason !== 'blocked')
              await this.ports.blocked(subject.id, error.reason).catch(() => undefined);
            wait('blocked');
          } else failed.push({ id: subject.id, ...named(subject), reason: message(error) });
        }
      }
    }
    await this.#save([...waiting.values()]);
    return { restarted, queued, skipped, failed };
  }

  /**
   * One pass over the queue: each waiting ferret that is now idle is restarted, unless the inventory still
   * refuses (it stays queued). An entry for a ferret that is gone, stopped, or — for an outdated-only entry —
   * current again is dropped. Overlapping calls share one pass, and an empty queue answers without a read.
   */
  drain(): Promise<void> {
    if (this.#queue?.length === 0 && this.#draining === undefined) return Promise.resolve();
    this.#draining ??= this.#locked(async () => await this.#drain()).finally(() => {
      this.#draining = undefined;
    });
    return this.#draining;
  }

  async #drain(): Promise<void> {
    const entries = await this.#entries();
    if (entries.length === 0) return;
    const kept: RestartQueueEntry[] = [];
    for (const entry of entries) {
      // Only the queued ferret is read: the drain never needs the rest of the fleet.
      const subject = await this.ports.subject(entry.id).catch(() => undefined);
      if (subject === undefined || !subject.running) continue;
      if (!subject.idle) {
        kept.push(entry);
        continue;
      }
      // Refused before, and nothing the gate reads has moved since: ask again only once the backoff is over.
      const retry = this.#retries.get(entry.id);
      if (retry !== undefined && retry.revision === subject.revision && this.#nowMs() < retry.atMs) {
        kept.push(entry);
        continue;
      }
      // Restarted only on proof: an outdated-only entry whose answer cannot be had is dropped, never restarted on a guess.
      if (entry.onlyIfOutdated && (await this.ports.outdated(entry.id).catch(() => [])).length === 0) continue;
      try {
        await this.ports.restart(entry.id, entry.origin ?? AGENT_ORIGIN, entry.requestedBy);
        this.#retries.delete(entry.id);
      } catch (error) {
        if (error instanceof RestartBusy) {
          kept.push({ ...entry, reason: 'in-flight' });
          this.#refused(entry.id, subject.revision, retry);
        } else if (error instanceof RestartBlocked) {
          // The old harness runs on, untouched: kept, tried again on the same backoff (a sign-in is seen at the next
          // try), and journalled only the first time it is blocked, never on every tick.
          if (entry.reason !== 'blocked') await this.ports.blocked(entry.id, error.reason).catch(() => undefined);
          kept.push({ ...entry, reason: 'blocked' });
          this.#refused(entry.id, subject.revision, retry);
        } else await this.ports.gaveUp(entry.id, message(error)).catch(() => undefined);
      }
    }
    await this.#save(kept);
  }

  /** Backs a refused restart off: doubling while the ferret's record stands still, from the start once it moves. */
  #refused(id: string, revision: string | undefined, previous: RetryAfter | undefined): void {
    const refusals = previous !== undefined && previous.revision === revision ? previous.refusals + 1 : 1;
    const waitMs = Math.min(RESTART_RETRY_BASE_MS * 2 ** (refusals - 1), RESTART_RETRY_CAP_MS);
    this.#retries.set(id, { revision, refusals, atMs: this.#nowMs() + waitMs });
  }
}

/** A ferret by callsign, the running one when a callsign was reused. */
const byName = (subjects: readonly RestartSubject[], reference: string): RestartSubject | undefined => {
  const wanted = reference.trim().replace(/^:/u, '').toLowerCase();
  const holders = subjects.filter(subject => subject.name?.toLowerCase() === wanted);
  return holders.find(subject => subject.running) ?? holders[0];
};

const named = (subject: { readonly name?: string | undefined }): { readonly name?: string } =>
  subject.name === undefined ? {} : { name: subject.name };
