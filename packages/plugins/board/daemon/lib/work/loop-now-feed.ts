import type { LoopNow, LoopNowSource } from '../../../contract/loop-now.ts';
import { type LoopNowBoard, type NameOf } from './loop-now.ts';

/** How often the Board asks Loops where its loops are, whole: it heals a push that was lost. */
export const LOOP_NOW_INTERVAL_MS = 30_000;

export interface LoopNowFeedPorts {
  /** The sources Loops contributes through `board.loop-now`, asked afresh each time (none when Loops is off). */
  readonly sources: () => readonly LoopNowSource[];
  readonly board: LoopNowBoard;
  /** The call name of a ferret; the id itself (or empty) when it has none. */
  readonly nameOf: (ferret: string) => Promise<string>;
  /** Writes the task's row again so its lane follows its loop, and tells the fleet; it throws when it cannot. */
  readonly relane: (task: string) => Promise<void>;
  /** The tasks whose stored lane disagrees with their loop now (after a restart, or a downgrade and back): they are written again. */
  readonly mismatched: (running: ReadonlySet<string>) => Promise<readonly string[]>;
  readonly nowMs: () => number;
  readonly warn: (text: string) => void;
}

/**
 * Brings what Loops tells about each task's loop to the Board's cards: the boot ask and the planning tick (`refresh`, the WHOLE answer of every
 * source) and each push (`subscribe`). Whatever changed is written to the task's row, one at a time, so a lane follows its loop and a card
 * never stands in Doing for ever: a source that is gone (Loops off) or a task no source names has no loop.
 */
export class LoopNowFeed {
  readonly #subscribed = new Map<LoopNowSource, () => void>();
  #tail: Promise<void> = Promise.resolve();

  constructor(private readonly ports: LoopNowFeedPorts) {}

  /** Runs `work` after everything queued before it (one writer, in the order things were told). */
  #later(work: () => Promise<void>): Promise<void> {
    const next = this.#tail.then(work, work);
    this.#tail = next.catch(() => undefined);
    return next;
  }

  async #names(next: LoopNow): Promise<NameOf> {
    const ferrets = next.now.kind === 'working' ? next.now.ferrets : [];
    const known = new Map<string, string>();
    for (const ferret of ferrets) {
      const name = await this.ports.nameOf(ferret).catch(() => ferret);
      if (name !== '' && name !== ferret) known.set(ferret, name);
    }
    return ferret => known.get(ferret);
  }

  async #follow(tasks: readonly string[]): Promise<void> {
    for (const task of new Set(tasks)) {
      try {
        await this.ports.relane(task);
      } catch (error) {
        this.ports.warn(`board: the lane of ${task} could not follow its loop: ${String(error)}`);
      }
    }
  }

  /** One push from a source: the whole present state of ONE task. */
  async #told(next: LoopNow): Promise<void> {
    const names = await this.#names(next);
    await this.#later(async () => {
      if (this.ports.board.apply(next, names)) await this.#follow([next.task]);
    });
  }

  #subscribe(): void {
    const live = new Set(this.ports.sources());
    for (const [source, stop] of [...this.#subscribed]) {
      if (live.has(source)) continue;
      stop();
      this.#subscribed.delete(source);
    }
    for (const source of live) {
      if (this.#subscribed.has(source) || source.subscribe === undefined) continue;
      this.#subscribed.set(
        source,
        source.subscribe(next => {
          void this.#told(next).catch((error: unknown) =>
            this.ports.warn(`board: a loop state of ${next.task} could not be taken: ${String(error)}`),
          );
        }),
      );
    }
  }

  /** The boot ask and the planning tick: every source's whole answer, then the lanes that disagree are written again. */
  async refresh(): Promise<void> {
    this.#subscribe();
    const askedAt = this.ports.nowMs();
    const answers: LoopNow[] = [];
    let whole = true;
    for (const source of this.ports.sources()) {
      try {
        answers.push(...(await source.all()));
      } catch (error) {
        // A source that cannot say leaves what was held of it alone: part of an answer is no answer.
        whole = false;
        this.ports.warn(`board: a loop source could not say where its loops are: ${String(error)}`);
      }
    }
    const names = new Map<string, NameOf>();
    for (const each of answers) names.set(each.task, await this.#names(each));
    await this.#later(async () => {
      const changed = this.ports.board.applyAll(
        answers,
        whole ? askedAt : Number.NEGATIVE_INFINITY,
        ferret => {
          for (const lookup of names.values()) {
            const name = lookup(ferret);
            if (name !== undefined) return name;
          }
          return undefined;
        },
      );
      const stored = await this.ports.mismatched(this.ports.board.runningTasks()).catch((error: unknown) => {
        this.ports.warn(`board: the lanes could not be compared with the loops: ${String(error)}`);
        return [] as readonly string[];
      });
      await this.#follow([...changed, ...stored]);
    });
  }

  /** Stops listening to every source. */
  stop(): void {
    for (const stop of this.#subscribed.values()) stop();
    this.#subscribed.clear();
  }
}
