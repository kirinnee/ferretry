import type { Cancel, FerretId, RedactionScope } from '@ferretry/kernel/contract';
import type { RemoteCommand, RemoteCommandEnd } from '@ferretry/plugin-remotes/contract';
import { ENDED_KEEPS_MS, type Piece, type ReadAnswer, type RunEnd, UNREAD_ENDS_MS } from '../../contract/index.ts';
import { HoldsSecret, nextPiece, StreamKept } from './output.ts';

/** What all ended runs together keep in memory; past it the oldest go first. */
const ENDED_KEEP_BYTES = 32 * 1_048_576;

export interface RunsPorts {
  readonly after: (ms: number, run: () => void) => Cancel;
  readonly redaction: <T>(fn: (scope: RedactionScope) => T | Promise<T>) => Promise<T>;
}

/** One command on a worker, from this side: what it printed so far, who still reads it, and how it is over. */
export class Run {
  readonly out = new StreamKept();
  readonly err = new StreamKept();
  end: RunEnd | undefined;
  #because: string | undefined;
  #stopped = false;
  #command: RemoteCommand | undefined;
  /** Counts what came: output, the end, the time of a read. */
  #news = 0;
  #unread: Cancel = () => undefined;
  readonly #waiting = new Set<() => void>();

  constructor(
    readonly id: string,
    readonly ferret: FerretId,
    readonly grant: FerretId,
    readonly worker: { readonly id: string; readonly name: string },
    readonly command: string,
    readonly at: number,
    private readonly keep: boolean,
    private readonly ports: RunsPorts,
  ) {}

  /** Takes the command that was sent; `settled` hears its end once. */
  runs(command: RemoteCommand, settled: (end: RunEnd) => void): void {
    this.#command = command;
    // Told to stop while it was being written down.
    if (this.#stopped) command.stop();
    this.#watch();
    void command.ended.then(ended => {
      this.end = this.#told(ended);
      this.#unread();
      this.#wake();
      settled(this.end);
    });
  }

  #told(ended: RemoteCommandEnd): RunEnd {
    return ended.kind === 'ended' && this.#because !== undefined ? { ...ended, because: this.#because } : ended;
  }

  output(fd: 1 | 2, bytes: Uint8Array): void {
    (fd === 1 ? this.out : this.err).add(bytes);
    this.#wake();
  }

  stop(because: string): void {
    if (this.end !== undefined) return;
    this.#because ??= because;
    this.#stopped = true;
    this.#command?.stop();
  }

  /** Why it ends, when the worker ends it with the grant. */
  endsBecause(because: string): void {
    this.#because ??= because;
  }

  /** What is new since `out` and `err`; waits up to `waitMs` for something. */
  async read(out: number, err: number, waitMs: number): Promise<ReadAnswer> {
    this.#watch();
    let until = false;
    const cancel = this.ports.after(waitMs, () => {
      until = true;
      this.#wake();
    });
    try {
      for (;;) {
        const before = this.#news;
        const answer = await this.#now(out, err);
        if (answer.pieces.length > 0 || answer.end !== undefined || until) return answer;
        // Something may have come while that look was being made.
        if (before === this.#news) await new Promise<void>(done => void this.#waiting.add(done));
      }
    } finally {
      cancel();
    }
  }

  async #now(out: number, err: number): Promise<ReadAnswer> {
    const over = this.end !== undefined;
    const pieces: Piece[] = [];
    const next = { out, err };
    try {
      for (const [stream, fd, name] of [
        [this.out, 1, 'out'],
        [this.err, 2, 'err'],
      ] as const) {
        const part = await nextPiece(stream, fd, next[name], over, this.ports.redaction);
        next[name] = part.next;
        if (part.piece !== undefined) pieces.push(part.piece);
      }
    } catch (error) {
      if (!(error instanceof HoldsSecret)) throw error;
      this.stop('It printed something that is no text and holds a stored secret, which is not shown.');
      next.out = this.out.size;
      next.err = this.err.size;
    }
    const all = next.out >= this.out.size && next.err >= this.err.size;
    return {
      worker: this.worker.name,
      pieces,
      ...next,
      ...(over && all && this.end !== undefined ? { end: this.end } : {}),
    };
  }

  #wake(): void {
    this.#news += 1;
    const waiting = [...this.#waiting];
    this.#waiting.clear();
    for (const done of waiting) done();
  }

  /**
   * Whoever ran it may be gone, killed hard: a command nobody reads is stopped, unless it was started to be kept. Counted from when a read
   * CAME, for one that waits here may be of somebody who is gone; a read waits much shorter than this, so a reader that lives comes again.
   */
  #watch(): void {
    if (this.keep || this.end !== undefined) return;
    this.#unread();
    this.#unread = this.ports.after(UNREAD_ENDS_MS, () =>
      this.stop(
        `Nobody read what it printed for ${UNREAD_ENDS_MS / 1000} seconds, so it was stopped. Start it with --keep to let it run on.`,
      ),
    );
  }
}

/** The runs of this daemon's life. What one printed is kept in memory only, and for ten minutes after its end. */
export class Runs {
  readonly #runs = new Map<string, Run>();

  constructor(private readonly ports: RunsPorts) {}

  get(id: string): Run | undefined {
    return this.#runs.get(id);
  }

  add(run: Run): void {
    this.#runs.set(run.id, run);
  }

  /** It never left: its id is free again. */
  drop(run: Run): void {
    this.#runs.delete(run.id);
  }

  /** The run is over: it stays for its reader a while, and the oldest go when they take too much. */
  over(run: Run): void {
    this.ports.after(ENDED_KEEPS_MS, () => this.drop(run));
    let bytes = 0;
    for (const old of [...this.#runs.values()].reverse()) {
      if (old.end === undefined) continue;
      bytes += old.out.size + old.err.size;
      if (bytes > ENDED_KEEP_BYTES && old !== run) this.drop(old);
    }
  }

  all(): readonly Run[] {
    return [...this.#runs.values()];
  }
}
