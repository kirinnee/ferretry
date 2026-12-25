/**
 * The money watcher when it cannot save: docs/loops-money.md "When Loops cannot save".
 *
 * Two cases, one rule: a stop that is DECIDED is carried out, even when nothing can be written.
 *  - A stop that is decided but cannot be written (`carryOut`): the members stop and the item is raised from memory under the SAME key the
 *    written stop will have, so the record and the item are one thing. The record is written when the database is back (`flush`).
 *  - Blind (`BlindWatch`): five observed minutes without ONE finished look. Nothing can be decided, so every living ferret that carries the
 *    loop stamp is stopped straight through Ferrets (its own loop-run file, no `loops.sqlite`) and ONE item is raised from memory.
 *    No run starts a member while blind. When the database is back each such run gets the ordinary `unknown` stop with its Go on.
 *
 * Nothing here reads or writes `loops.sqlite`. Everything it needs it takes from memory and from Ferrets.
 */
import type { FerretId, FerretsApi, FerretSummary } from '@ferretry/core-ferrets/contract';
import { NEWER_FILE_WORDS } from '@ferretry/kernel/contract';
import type { RoundRunRow } from '../../../contract/round-run.ts';
import { bounded, type After } from '../bounded.ts';
import type { MoneyStop } from './money-store.ts';

/** The timer's own beat counts at most this long: a computer asleep for eight hours adds ONE beat, not eight hours. */
const BLIND_BEAT_CAP_MS = 30_000;
/** Beats added up, without one finished look, after which the watcher counts as blind: five real minutes of silence. */
const BLIND_AFTER_MS = 5 * 60_000;

/** The key of one blind episode: the first affected run and the moment its first member stood stopped. */
export const blindKey = (first: string, sinceMs: number): string => `unknown:blind:${first}:${String(sinceMs)}`;

export const BLIND_TITLE = 'Loops stopped: spending could not be saved.';
export const BLIND_STOP_SENTENCE =
  'Ferretry could not save what this run spent, so its helpers were stopped. Nothing goes on by itself.';

/**
 * What the database itself said, from a `LoopsStoreError` (read by its `failure`, so this file imports nothing from the store): `failed` carries the
 * database's own words (a full disk says so), `damaged` with the newer-file sentence is that sentence. Anything else: no words of its own.
 */
function databaseWords(error: unknown): { readonly text: string; readonly newer: boolean } | undefined {
  const failure = (
    error as { failure?: { kind?: unknown; message?: unknown; damage?: { sentence?: unknown } } } | null | undefined
  )?.failure;
  if (failure === undefined || failure === null || typeof failure !== 'object') return undefined;
  if (failure.kind === 'failed' && typeof failure.message === 'string') return { text: failure.message, newer: false };
  if (failure.kind === 'damaged' && failure.damage?.sentence === NEWER_FILE_WORDS)
    return { text: NEWER_FILE_WORDS, newer: true };
  return undefined;
}

/** The help of the item says what the database said: free space for a full disk, its own sentence for a file of another version. */
export function blindHelp(error: unknown): string {
  const words = databaseWords(error);
  const text = words?.text ?? (error instanceof Error ? error.message : String(error));
  if (words?.newer === true) return `${NEWER_FILE_WORDS} Start the version that wrote it, or move the file aside.`;
  if (text === NEWER_FILE_WORDS || text.includes('changed by another version'))
    return `${NEWER_FILE_WORDS} Start the version that wrote it, or move the file aside.`;
  if (/ENOSPC|no space|disk.*full|database or disk is full|SQLITE_FULL/iu.test(text))
    return 'Free some space on this computer. Then choose Go on on the task.';
  return `Ferretry could not read or write what runs spent (${text.slice(0, 160)}). Restart Ferretry. Then choose Go on on the task.`;
}

export interface BlindItem {
  /** The money stop's key, without the `loops.money:` prefix: the written stop and this item are one thing. */
  readonly key: string;
  readonly title: string;
  readonly why: string;
  readonly context: string;
  readonly task?: string;
}

export interface PendingStop {
  readonly stop: MoneyStop;
  readonly affected: readonly RoundRunRow[];
  /** Why it could not be written: the item says what the database said. */
  readonly error?: unknown;
}

/** One stop of a member, one item, one stop of a run: each side by side with the others, none waits for another for longer than this. */
const STEP_BOUND_MS = 5_000;

export interface BlindDeps {
  readonly nowMs: () => number;
  readonly ferrets: FerretsApi;
  readonly after: After;
  /** Ends a run for money (the runner's own stop): bounded here, never held in the money lane. */
  readonly stopRun?: (run: RoundRunRow, sentence: string) => Promise<void>;
  /** Raises the item from memory (through Asks); absent: nothing can be raised and that is said. */
  readonly raise?: (item: BlindItem) => Promise<void>;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

const WARN_EVERY_MS = 60_000;

export interface KnownRun {
  readonly task: string;
  readonly generation: number;
  readonly project: string;
  readonly folder: string;
}

export class BlindWatch {
  #lastBeatAt: number | undefined;
  #unfinishedMs = 0;
  #blind = false;
  #episode: { readonly key: string; raised: boolean; readonly runs: ReadonlyMap<string, KnownRun> } | undefined;
  /** The moment that names a blind time without any good look before it: fixed until a look finishes, so its item keeps ONE key. */
  #blindSince: number | undefined;
  readonly #pending = new Map<string, PendingStop>();
  readonly #raised = new Set<string>();
  readonly #lastWarn = new Map<string, number>();
  readonly #deps: BlindDeps;

  constructor(deps: BlindDeps) {
    this.#deps = deps;
  }

  /** True from the look that made the watcher blind until a look finishes. */
  get isBlind(): boolean {
    return this.#blind;
  }

  /** The memory key of the blind item, once it is raised, so the stop written later has the same key. */
  get episodeKey(): string | undefined {
    return this.#episode?.key;
  }

  get pending(): readonly PendingStop[] {
    return [...this.#pending.values()];
  }

  /** One look FINISHED (nothing it needs from the database failed): the count starts again. */
  finished(): void {
    this.#unfinishedMs = 0;
    this.#blind = false;
    this.#blindSince = undefined;
  }

  /**
   * One beat of the job's own timer, whether or not a look is running: it adds the time since the last beat, at most 30 seconds, while
   * no look has finished. So full silence is five real minutes however long one hung look takes, and a night asleep adds one beat.
   * Returns true while the watcher is blind.
   */
  beat(): boolean {
    const now = this.#deps.nowMs();
    const gap = this.#lastBeatAt === undefined ? 0 : Math.min(BLIND_BEAT_CAP_MS, Math.max(0, now - this.#lastBeatAt));
    this.#lastBeatAt = now;
    this.#unfinishedMs += gap;
    if (this.#unfinishedMs >= BLIND_AFTER_MS) this.#blind = true;
    return this.#blind;
  }

  /** Said at most once a minute per kind: a database that stays away is not said every 15 seconds. */
  private said(kind: string, what: string, detail: Readonly<Record<string, string>>): void {
    const now = this.#deps.nowMs();
    if (now - (this.#lastWarn.get(kind) ?? -WARN_EVERY_MS) < WARN_EVERY_MS) return;
    this.#lastWarn.set(kind, now);
    this.#deps.warn(what, detail);
  }

  /** The ferrets that carry a loop stamp (a stamp that cannot be read counts: it is still a member of some run). */
  private async stamped(): Promise<readonly FerretSummary[]> {
    return (await this.#deps.ferrets.list()).filter(
      each => each.loopRun !== undefined || each.loopRunUnreadable === true,
    );
  }

  /** Every living member stops SIDE BY SIDE, each with its own limit: one stop that hangs never keeps the others alive. */
  private async stopAll(members: readonly FerretSummary[], sentence: string): Promise<void> {
    await Promise.allSettled(
      members
        .filter(each => each.state !== 'stopped')
        .map(async each => {
          try {
            await bounded(
              this.#deps.after,
              STEP_BOUND_MS,
              'a member stop',
              async () => await this.#deps.ferrets.stop(each.id as FerretId, 'polite', sentence),
            );
          } catch (error) {
            this.said(`stop:${each.id}`, 'a money member could not be stopped; the next look tries again', {
              ferret: each.id,
              error: String(error),
            });
          }
        }),
    );
  }

  private async raiseOnce(item: BlindItem): Promise<boolean> {
    if (this.#raised.has(item.key)) return true;
    if (this.#deps.raise === undefined) {
      this.said('raise', 'the money item cannot be raised from memory here', { key: item.key });
      return false;
    }
    try {
      const raise = this.#deps.raise;
      await bounded(this.#deps.after, STEP_BOUND_MS * 2, 'the item', async () => await raise(item));
      this.#raised.add(item.key);
      return true;
    } catch (error) {
      this.said('raise', 'the money item could not be raised; the next look tries again', {
        key: item.key,
        error: String(error),
      });
      return false;
    }
  }

  /**
   * Blind: stop every living ferret that carries the loop stamp, and raise ONE item. Runs on every blind look, so a member that starts or
   * wakes in between is stopped too and an item that could not be raised is tried again.
   */
  async actBlind(known: ReadonlyMap<string, KnownRun>, error: unknown, goodLookAt?: number): Promise<void> {
    let members: readonly FerretSummary[];
    try {
      members = await this.stamped();
    } catch (reason) {
      this.said('roster', 'the money watcher is blind and the roster of ferrets cannot be read either; trying again', {
        error: String(reason),
      });
      return;
    }
    await this.stopAll(members, BLIND_STOP_SENTENCE);
    // Nothing carries the loop stamp: nothing was stopped, so nothing is told.
    if (members.every(each => each.loopRun === undefined)) return;
    // The runs of the item are only the real ones: in the last good read, or with a member that is not stopped. A run that waits for
    // Kirin at its limit keeps its stamps and is not named (nor can it be the first name of the key). They are kept with the episode,
    // so a repeated raise names the same ones.
    const runs = new Map<string, KnownRun>(this.#episode?.runs ?? []);
    if (this.#episode === undefined)
      for (const each of members) {
        const stamp = each.loopRun;
        if (stamp === undefined) continue;
        const id = `${stamp.task}:${String(stamp.generation)}`;
        if (each.state === 'stopped' && !known.has(id)) continue;
        runs.set(id, known.get(id) ?? { task: stamp.task, generation: stamp.generation, project: '', folder: '' });
      }
    const first = [...runs.keys()].sort()[0];
    // A NEW episode needs a run that is really working: one in the last good read or a member that is not stopped. A run that waits for
    // Kirin at its limit keeps its stamps and is no reason for an item. (An episode that exists goes on, so an item is tried again.)
    if (this.#episode === undefined && runs.size === 0) return;
    if (this.#episode === undefined) {
      // One episode, one key: the first affected run and the moment its first member stood stopped. Another blind time of the SAME run
      // is another episode with another key (so it is another item and another stop). After a restart the moment is read from the
      // stopped member again (money-service.ts), so the same episode stays one item.
      // The moment is the last good look: the same before and after a restart (it is stored), and new for the next blindness.
      this.#blindSince ??= this.#deps.nowMs();
      this.#episode = { key: blindKey(first ?? 'machine', goodLookAt ?? this.#blindSince), raised: false, runs };
    }
    const key = this.#episode.key;
    const task = first?.split(':')[0];
    this.#episode.raised = await this.raiseOnce({
      key,
      title: BLIND_TITLE,
      why: 'What they spent cannot be saved, so Loops cannot keep their money limits.',
      context: [
        'Every ferret that works for a loop was stopped, and none starts again by itself.',
        blindHelp(error),
        ...[...runs.values()].map(run =>
          run.folder === '' ? `Task ${run.task}.` : `Task ${run.task}: work is kept in \`${run.folder}\`.`,
        ),
      ].join('\n'),
      ...(task === undefined ? {} : { task }),
    });
  }

  /**
   * A stop that is decided but cannot be written is REMEMBERED here (in the money lane nothing else happens: no stop, no wait) and carried
   * out after the look's runs by `carryOutAll`, in every look, until the database takes the record. A run with a pending stop is never
   * decided again (`pendingFor`): one key, one item, one pending, however long the disk stays full.
   */
  remember(pending: PendingStop, error: unknown): void {
    if (!this.#pending.has(pending.stop.key)) this.#pending.set(pending.stop.key, { ...pending, error });
  }

  /** The stop that waits to be written for this run, when there is one. */
  pendingFor(run: { readonly task: string; readonly generation: number }): PendingStop | undefined {
    return [...this.#pending.values()].find(each =>
      each.affected.some(row => row.task === run.task && row.generation === run.generation),
    );
  }

  /** The stop keys that exist only in memory: the item for one is still open, whatever the saved stops say. */
  memoryKeys(): ReadonlySet<string> {
    return new Set([...this.#pending.keys(), ...(this.#episode === undefined ? [] : [this.#episode.key])]);
  }

  /** The item first, then the members and the runs, all side by side, each with its limit, until the record is written. */
  async carryOutAll(): Promise<void> {
    await Promise.allSettled([...this.#pending.values()].map(async pending => await this.carryOne(pending)));
  }

  private async carryOne(pending: PendingStop): Promise<void> {
    const first = pending.stop.runs[0];
    const item = this.raiseOnce({
      key: pending.stop.key,
      title: BLIND_TITLE,
      why: pending.stop.sentence,
      context: [pending.stop.sentence, blindHelp(pending.error)].join('\n'),
      ...(first === undefined ? {} : { task: first.task }),
    });
    const wanted = new Set(pending.affected.map(run => `${run.task}:${String(run.generation)}`));
    let members: readonly FerretSummary[] = [];
    try {
      members = (await this.stamped()).filter(
        each => each.loopRun !== undefined && wanted.has(`${each.loopRun.task}:${String(each.loopRun.generation)}`),
      );
    } catch (reason) {
      this.said('roster', 'the members of a stopped run cannot be listed; the next look tries again', {
        error: String(reason),
      });
    }
    const stopRun = this.#deps.stopRun;
    await Promise.allSettled([
      item,
      this.stopAll(members, pending.stop.sentence),
      ...(stopRun === undefined
        ? []
        : pending.affected.map(async run => {
            try {
              await bounded(
                this.#deps.after,
                STEP_BOUND_MS * 3,
                'the stop of a run',
                async () => await stopRun(run, pending.stop.sentence),
              );
            } catch (error) {
              this.said(`run:${run.task}`, 'a run that must stop for money could not be stopped yet', {
                task: run.task,
                error: String(error),
              });
            }
          })),
    ]);
  }

  /** Called after a pending record was written. */
  written(key: string): void {
    this.#pending.delete(key);
  }

  /** Forgets the episode once its records are written (the ordinary stop and item now carry it). */
  closeEpisode(): void {
    // The key stays in what was raised: the next blind time has another key (the last good look is in it), and this one is never raised twice.
    this.#episode = undefined;
  }

  /** True when `error` should be told once, not every look. */
  warnOnce(kind: string, what: string, detail: Readonly<Record<string, string>>): void {
    this.said(kind, what, detail);
  }
}
