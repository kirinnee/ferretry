import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { HeldPipeRecord } from '../../../contract/held-pipes.ts';
import { LineCursor } from '../../lib/held-pipes/line-cursor.ts';

/** One pinned output file, read in fixed-size pieces only when the caller asks for its next record. */
export interface HeldOutput {
  read(offset: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

export class Follower {
  readonly #cursor: LineCursor;
  #stopped = false;
  #finished = false;
  #reading = false;
  #position: number;
  #abort = new AbortController();
  constructor(
    private readonly output: HeldOutput,
    private readonly clock: Clock,
    offset: number,
    maxLine: number,
  ) {
    this.#cursor = new LineCursor(offset, maxLine);
    this.#position = offset;
  }

  finish(): void {
    this.#finished = true;
  }
  stop(): void {
    this.#stopped = true;
    this.#abort.abort();
    void this.output.close();
  }

  async *records(): AsyncIterable<HeldPipeRecord> {
    if (this.#reading) throw new Error('a held pipe has only one reader');
    this.#reading = true;
    let idleMs = 10;
    try {
      while (!this.#stopped) {
        const finishedBeforeRead = this.#finished;
        const bytes = await this.output.read(this.#position);
        if (this.#stopped) return;
        if (bytes.length === 0) {
          if (finishedBeforeRead) return;
          await this.clock.sleep(milliseconds(idleMs), this.#abort.signal);
          idleMs = Math.min(200, idleMs * 2);
          continue;
        }
        idleMs = 10;
        this.#position += bytes.length;
        for (const record of this.#cursor.push(bytes).records) {
          if (this.#stopped) return;
          yield record;
        }
      }
    } catch (error) {
      if (!this.#stopped) throw error;
    } finally {
      await this.output.close();
    }
  }
}
