import type { RepositoryProbe } from './ferret-projects.ts';

/** The most folders remembered; the oldest answer goes first. */
export const MAX_KEPT_FOLDERS = 4_096;
/** A folder outside every repository (or gone) is asked about again after this long: it may become one. */
export const NO_REPOSITORY_TTL_MS = 10 * 60_000;

interface Kept {
  readonly answer: Promise<string | null>;
  /** When a "no repository" answer stops counting; absent for a repository, whose folder never changes it. */
  until?: number;
}

/**
 * A repository probe that asks Git ONCE per folder: which repository a folder is in does not change while it stands there, so a
 * reader that goes over many ferrets again and again (what waits on the owner in a project) pays for each folder one time.
 */
export class KeptRepositories implements RepositoryProbe {
  readonly #kept = new Map<string, Kept>();

  constructor(
    private readonly probe: RepositoryProbe,
    private readonly nowMs: () => number,
  ) {}

  async commonDirectory(folder: string): Promise<string | null> {
    const held = this.#kept.get(folder);
    if (held !== undefined && (held.until === undefined || held.until > this.nowMs())) return await held.answer;
    const kept: Kept = { answer: this.probe.commonDirectory(folder) };
    this.#kept.delete(folder);
    this.#kept.set(folder, kept);
    if (this.#kept.size > MAX_KEPT_FOLDERS) {
      const oldest = this.#kept.keys().next().value;
      if (oldest !== undefined) this.#kept.delete(oldest);
    }
    const answer = await kept.answer;
    if (answer === null) kept.until = this.nowMs() + NO_REPOSITORY_TTL_MS;
    return answer;
  }
}
