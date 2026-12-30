import type { RepositoryProbe } from './ferret-projects.ts';

/** The most folders remembered; the oldest answer goes first. */
export const MAX_KEPT_FOLDERS = 4_096;

/**
 * A repository probe that asks Git ONCE per folder until it is told to {@link forget}, so a reader that goes over many ferrets again and
 * again (what waits on the owner in a project) pays for a folder once, however many ferrets stand in it. An answer that did not come
 * (the probe rejects) is not kept: the next reader asks again.
 */
export class KeptRepositories implements RepositoryProbe {
  readonly #kept = new Map<string, Promise<string | null>>();

  #span: number | undefined;

  /** @param span the span of time it is now, by its number: when it turns, every answer is forgotten. Absent: only {@link forget} does. */
  constructor(
    private readonly probe: RepositoryProbe,
    private readonly span?: () => number,
  ) {}

  async commonDirectory(folder: string): Promise<string | null> {
    const span = this.span?.();
    if (span !== this.#span) this.forget();
    this.#span = span;
    const held = this.#kept.get(folder);
    if (held !== undefined) return await held;
    const answer = this.probe.commonDirectory(folder);
    this.#kept.set(folder, answer);
    if (this.#kept.size > MAX_KEPT_FOLDERS) {
      const oldest = this.#kept.keys().next().value;
      if (oldest !== undefined) this.#kept.delete(oldest);
    }
    try {
      return await answer;
    } catch (error) {
      if (this.#kept.get(folder) === answer) this.#kept.delete(folder);
      throw error;
    }
  }

  /** Every folder is asked about again: a folder may become a repository, and a work tree may be pointed at another one. */
  forget(): void {
    this.#kept.clear();
  }
}
