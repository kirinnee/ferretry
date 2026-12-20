import type { StatePort } from '@ferretry/kernel/contract';
import { AttemptsFile } from '../../contract/attempts.state.ts';
import type { AttemptStore } from '../lib/attempts/ledger.ts';
import { type SendEntry, isFinished } from '../lib/attempts/rules.ts';

/** What the store needs of the kernel's state: one JSONL file, appended to, read in pieces and replaced whole. */
export type AttemptState = Pick<StatePort, 'append' | 'lines' | 'write'>;

export interface AttemptStoreOptions {
  /** How many finished sends the file keeps when it is rewritten; the newest win. Unfinished sends are always kept. */
  readonly keepFinished?: number;
  /** How many lines past one per send the file may hold before it is rewritten. */
  readonly slackLines?: number;
}

const KEEP_FINISHED = 2_000;
const SLACK_LINES = 2_000;

/**
 * The attempt ledger's disk, on the kernel's state port: one JSON line per move, each the whole send, appended before the
 * move is believed (S-2). The file is read once, a piece at a time, when the store opens; it is replaced whole from the
 * live sends when it has grown past them, with the oldest finished sends dropped beyond the keep count.
 */
export class AttemptStateStore implements AttemptStore {
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly state: AttemptState,
    private readonly entries: Map<string, SendEntry>,
    private lines: number,
    private readonly keepFinished: number,
    private readonly slackLines: number,
  ) {}

  static async open(state: AttemptState, options: AttemptStoreOptions = {}): Promise<AttemptStateStore> {
    const entries = new Map<string, SendEntry>();
    let lines = 0;
    for await (const line of state.lines(AttemptsFile)) {
      lines += 1;
      entries.set(line.sendId, line as SendEntry);
    }
    const store = new AttemptStateStore(
      state,
      entries,
      lines,
      options.keepFinished ?? KEEP_FINISHED,
      options.slackLines ?? SLACK_LINES,
    );
    await store.serial(() => store.compact());
    return store;
  }

  put(entry: SendEntry): Promise<void> {
    return this.serial(async () => {
      await this.state.append(AttemptsFile, entry);
      this.entries.set(entry.sendId, entry); // only what is on disk is believed
      this.lines += 1;
      await this.compact();
    });
  }

  get(sendId: string): Promise<SendEntry | undefined> {
    return Promise.resolve(this.entries.get(sendId));
  }

  pending(): Promise<readonly SendEntry[]> {
    return Promise.resolve([...this.entries.values()].filter(entry => !isFinished(entry)));
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Replaces the file with the live sends once it has grown far past them, dropping the oldest finished ones. */
  private async compact(): Promise<void> {
    if (this.lines <= this.entries.size + this.slackLines) return;
    const finished = [...this.entries.values()].filter(isFinished);
    const drop = finished.slice(0, Math.max(0, finished.length - this.keepFinished));
    const kept = [...this.entries.values()].filter(entry => !drop.includes(entry));
    // A JSONL file is replaced with an ARRAY of its lines (the port's own rule), whatever one line's shape is.
    await this.state.write(AttemptsFile, kept as never);
    for (const gone of drop) this.entries.delete(gone.sendId);
    this.lines = kept.length;
  }
}
