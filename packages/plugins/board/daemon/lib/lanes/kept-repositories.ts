import type { RepositoryProbe } from './ferret-projects.ts';

/** The most folders remembered; the oldest answer goes first. */
export const MAX_KEPT_FOLDERS = 4_096;
/** How long an answer counts: a folder may become a repository, and a work tree may be pointed at another one. */
export const REPOSITORY_KEPT_MS = 5 * 60_000;

interface Kept {
  readonly answer: Promise<string | null>;
  readonly until: number;
}

/**
 * A repository probe that asks Git ONCE per folder while its answer counts, so a reader that goes over many ferrets again and
 * again (what waits on the owner in a project) pays for a folder once, however many ferrets stand in it.
 */
export class KeptRepositories implements RepositoryProbe {
  readonly #kept = new Map<string, Kept>();

  constructor(
    private readonly probe: RepositoryProbe,
    private readonly nowMs: () => number,
  ) {}

  async commonDirectory(folder: string): Promise<string | null> {
    const held = this.#kept.get(folder);
    if (held !== undefined && held.until > this.nowMs()) return await held.answer;
    const kept: Kept = { answer: this.probe.commonDirectory(folder), until: this.nowMs() + REPOSITORY_KEPT_MS };
    this.#kept.delete(folder);
    this.#kept.set(folder, kept);
    if (this.#kept.size > MAX_KEPT_FOLDERS) {
      const oldest = this.#kept.keys().next().value;
      if (oldest !== undefined) this.#kept.delete(oldest);
    }
    return await kept.answer;
  }

  /** Every folder is asked about again: something that decides the answers changed. */
  forget(): void {
    this.#kept.clear();
  }
}
