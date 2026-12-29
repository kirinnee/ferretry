/**
 * THE CHANGES THIS FERRET MADE TO FILES GIT KNOWS: a file that had no change of anybody's when the ferret wrote to it holds only the ferret's own
 * since. It is so for as long as the file is as the ferret left it: another size or time than right after its command, and the change may be the
 * person's.
 */
import { stat } from 'node:fs/promises';

const MAX_EDITS = 1_000;

const stampOf = async (path: string): Promise<string | undefined> => {
  const there = await stat(path).catch(() => undefined);
  return there === undefined ? undefined : `${there.size} ${there.mtimeMs} ${there.ino}`;
};

export class Edits {
  readonly #stamps = new Map<string, string | undefined>();
  #fresh = new Set<string>();

  has(path: string): boolean {
    return this.#stamps.has(path);
  }

  /** The command that is let go now writes to these. */
  add(paths: Iterable<string>): void {
    for (const path of paths) {
      if (this.#stamps.size < MAX_EDITS || this.#stamps.has(path)) this.#stamps.set(path, undefined);
      this.#fresh.add(path);
    }
  }

  /**
   * Right after a command: what it wrote is kept as it left it. And before the next one: what somebody changed since is not the ferret's alone.
   */
  async looksAgain(): Promise<void> {
    const fresh = this.#fresh;
    this.#fresh = new Set();
    await Promise.all(
      [...this.#stamps].map(async ([path, stamp]) => {
        const now = await stampOf(path);
        if (now !== undefined && fresh.has(path)) this.#stamps.set(path, now);
        else if (now === undefined || now !== stamp) this.#stamps.delete(path);
      }),
    );
  }
}
