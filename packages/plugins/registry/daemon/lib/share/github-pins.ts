/** Bounded witnesses that THIS daemon resolved a named branch/tag or checked its repository's history. */
export class GitHubPinLedger {
  readonly #pins = new Set<string>();
  constructor(private readonly maxKept = 256) {}
  has(repository: string, commit: string): boolean {
    return this.#pins.has(`${repository.toLowerCase()}@${commit}`);
  }
  remember(repository: string, commit: string): void {
    const key = `${repository.toLowerCase()}@${commit}`;
    this.#pins.delete(key);
    this.#pins.add(key);
    while (this.#pins.size > this.maxKept) this.#pins.delete(this.#pins.values().next().value as string);
  }
}
