/**
 * Where a command is on this machine, answered SYNCHRONOUSLY from what was looked up before.
 *
 * The catalogue asks for a command inside plain functions (`locate`, `commandExists`) and the kernel's
 * `paths.which` answers asynchronously, so the lookup is done ahead: {@link CommandCache.prime} resolves the names the
 * next read will ask about (the harness commands, every MCP server command), and {@link CommandCache.which} answers
 * from that. A name never primed is NOT found (the safe answer: a start is refused with "install it", never launched
 * on a guess), and a lookup older than the window is made again at the next prime, so a tool installed since is seen
 * by the next read without a daemon restart.
 */
export interface CommandSource {
  which(name: string): Promise<string | undefined>;
}

/** How long a lookup is trusted before the next prime asks again. */
const COMMAND_LOOKUP_WINDOW_MS = 10_000;

/** How many lookups the cache keeps; past it the least recently used is forgotten. */
const COMMAND_LOOKUP_LIMIT = 256;

export class CommandCache {
  readonly #found = new Map<string, { readonly path: string | undefined; readonly at: number }>();

  constructor(
    private readonly source: CommandSource,
    private readonly now: () => number,
    private readonly windowMs: number = COMMAND_LOOKUP_WINDOW_MS,
  ) {}

  /** The path `name` resolved to at the last prime, or `undefined` when it was not found (or never looked up). */
  which(name: string): string | undefined {
    const known = this.#found.get(name);
    if (known !== undefined) this.#remember(name, known);
    return known?.path;
  }

  /** Looks every name up whose answer is older than the window. A lookup that throws counts as not found. */
  async prime(names: Iterable<string>): Promise<void> {
    const now = this.now();
    await this.#lookUp(
      [...new Set(names)].filter(name => {
        const known = this.#found.get(name);
        return known === undefined || now - known.at >= this.windowMs;
      }),
    );
  }

  /**
   * Looks every name up AGAIN, whatever the window says. For the moment a cached "not found" would be wrong: right after
   * something installed a tool, and before an install plans against managers nobody has looked up yet.
   */
  async refresh(names: Iterable<string>): Promise<void> {
    await this.#lookUp([...new Set(names)]);
  }

  async #lookUp(names: readonly string[]): Promise<void> {
    const now = this.now();
    await Promise.all(
      names.map(async name => {
        const path = await this.source.which(name).catch(() => undefined);
        this.#remember(name, { path, at: now });
      }),
    );
  }

  // Insert-or-move to the newest slot, then forget the oldest past the limit.
  #remember(name: string, value: { readonly path: string | undefined; readonly at: number }): void {
    this.#found.delete(name);
    this.#found.set(name, value);
    for (const oldest of this.#found.keys()) {
      if (this.#found.size <= COMMAND_LOOKUP_LIMIT) break;
      this.#found.delete(oldest);
    }
  }
}
