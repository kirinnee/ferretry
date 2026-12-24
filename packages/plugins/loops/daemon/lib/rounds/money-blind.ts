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
import type { MoneyStop } from './money-store.ts';

/** Time between two looks counts at most this long (the same cap as the money look: a sleeping computer is not time watched). */
export const BLIND_LOOK_CAP_MS = 30_000;
/** Observed time, without one finished look, after which the watcher counts as blind. */
export const BLIND_AFTER_MS = 5 * 60_000;
/** Two looks in a row: one bad look is a hiccup, never a stop. */
export const BLIND_LOOKS = 2;

export const BLIND_TITLE = 'Loops stopped: Ferretry could not save what they spent.';
export const BLIND_STOP_SENTENCE =
  'Ferretry could not save what this run spent, so its helpers were stopped. Nothing goes on by itself.';

/** The help of the item says what the database said: free space for a full disk, its own sentence for a file of another version. */
export function blindHelp(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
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
}

export interface BlindDeps {
  readonly nowMs: () => number;
  readonly ferrets: FerretsApi;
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
  #lastLookAt: number | undefined;
  #observedMs = 0;
  #failedLooks = 0;
  #blind = false;
  #episode: { readonly key: string; raised: boolean } | undefined;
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

  /** One finished look: nothing is blind any more. A pending record is written by `flush`, the episode's runs by `recoverable`. */
  finished(): void {
    this.#lastLookAt = this.#deps.nowMs();
    this.#observedMs = 0;
    this.#failedLooks = 0;
    this.#blind = false;
  }

  /** One look that did not finish. Returns true when the watcher is now blind. */
  failed(): boolean {
    const now = this.#deps.nowMs();
    const gap = this.#lastLookAt === undefined ? 0 : Math.min(BLIND_LOOK_CAP_MS, Math.max(0, now - this.#lastLookAt));
    this.#lastLookAt = now;
    this.#observedMs += gap;
    this.#failedLooks += 1;
    if (this.#failedLooks >= BLIND_LOOKS && this.#observedMs >= BLIND_AFTER_MS) this.#blind = true;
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

  private async stopAll(members: readonly FerretSummary[], sentence: string): Promise<void> {
    for (const each of members) {
      if (each.state === 'stopped') continue;
      try {
        await this.#deps.ferrets.stop(each.id as FerretId, 'polite', sentence);
      } catch (error) {
        this.said(`stop:${each.id}`, 'a money member could not be stopped; the next look tries again', {
          ferret: each.id,
          error: String(error),
        });
      }
    }
  }

  private async raiseOnce(item: BlindItem): Promise<boolean> {
    if (this.#raised.has(item.key)) return true;
    if (this.#deps.raise === undefined) {
      this.said('raise', 'the money item cannot be raised from memory here', { key: item.key });
      return false;
    }
    try {
      await this.#deps.raise(item);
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
  async actBlind(known: ReadonlyMap<string, KnownRun>, error: unknown): Promise<void> {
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
    const runs = new Map<string, KnownRun>();
    for (const each of members) {
      const stamp = each.loopRun;
      if (stamp === undefined) continue;
      const id = `${stamp.task}:${String(stamp.generation)}`;
      runs.set(id, known.get(id) ?? { task: stamp.task, generation: stamp.generation, project: '', folder: '' });
    }
    for (const [id, run] of known) if (!runs.has(id)) runs.set(id, run);
    const first = [...runs.keys()].sort()[0];
    // The key is the first affected run, so the same fault found again after a restart raises the same item, never a second one.
    const key = `unknown:blind:${first ?? 'machine'}`;
    this.#episode ??= { key, raised: false };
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
   * A stop that is decided but cannot be written: the members of its runs stop, the item is raised from memory under the key the stop will
   * have, and the record waits for the database.
   */
  async carryOut(pending: PendingStop, error: unknown): Promise<void> {
    this.#pending.set(pending.stop.key, pending);
    try {
      const wanted = new Set(pending.affected.map(run => `${run.task}:${String(run.generation)}`));
      const members = (await this.stamped()).filter(
        each => each.loopRun !== undefined && wanted.has(`${each.loopRun.task}:${String(each.loopRun.generation)}`),
      );
      await this.stopAll(members, pending.stop.sentence);
    } catch (reason) {
      this.said('roster', 'the members of a stopped run cannot be listed; the next look tries again', {
        error: String(reason),
      });
    }
    const first = pending.stop.runs[0];
    await this.raiseOnce({
      key: pending.stop.key,
      title: BLIND_TITLE,
      why: pending.stop.sentence,
      context: [pending.stop.sentence, blindHelp(error)].join('\n'),
      ...(first === undefined ? {} : { task: first.task }),
    });
  }

  /** Called after a pending record was written. */
  written(key: string): void {
    this.#pending.delete(key);
  }

  /** Forgets the episode once its records are written (the ordinary stop and item now carry it). */
  closeEpisode(): void {
    this.#episode = undefined;
  }

  /** True when `error` should be told once, not every look. */
  warnOnce(kind: string, what: string, detail: Readonly<Record<string, string>>): void {
    this.said(kind, what, detail);
  }
}

