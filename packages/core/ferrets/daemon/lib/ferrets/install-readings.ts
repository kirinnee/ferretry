import type { Harness, HarnessInstallReading } from '../../../contract/index.ts';

/**
 * The longest one `discover()` may take before the harness is read as not answering. The slowest honest one is dsh's
 * (`node --version` 5 s, then its own entry 20 s), so this sits just above that.
 */
export const INSTALL_DEADLINE_MS = 30_000;
/** How long an installed tool's reading is served before a background refresh starts. */
export const INSTALL_FOUND_TTL_MS = 60_000;
/** The same for a missing or silent tool: shorter, so an install a person has just made shows up. */
export const INSTALL_MISSING_TTL_MS = 10_000;
/** A reason is a sentence for a person; a harness that sends a page is cut here. */
const MAX_REASON = 300;
/** A version is a short token; the app's view schema refuses more than this, so it is cut here, never left to fail a whole screen. */
const MAX_VERSION = 64;

interface Entry {
  readonly reading: HarnessInstallReading;
  readonly at: number;
}

export interface InstallReadingsDeps {
  /** The harness keys installed now. */
  readonly keys: () => readonly string[];
  readonly harness: (key: string) => Pick<Harness, 'discover'> | undefined;
  /** Milliseconds, on the kernel clock. */
  readonly now: () => number;
  /** Runs `fire` once after `ms` and returns how to cancel it. Unbound only in a unit fixture: then nothing is bounded. */
  readonly after?: (ms: number, fire: () => void) => () => void;
}

/**
 * Whether each harness is on this machine, as the LAST `discover()` said. Never awaited by a caller (never-block):
 * `discover()` may start the tool to ask its version (docs/harness-paths.md: "nothing is launched to find out" holds on
 * the request path; {@link reread}, after an install, is the one call that waits), so a read answers from memory at once
 * and, when it has no reading or a stale one, starts ONE
 * background `discover()` for that key. Nothing starts a read but a read: a daemon that nobody asks about its harnesses
 * runs none. A `discover()` that throws or outlives {@link INSTALL_DEADLINE_MS} is read as not installed (a late answer
 * is ignored), and only found/version/reason leave. The reason is the harness's own sentence and may itself name the binary's path (claude-code and codex do); the same sentence already reaches a `fleet.use` caller through `GET /v1/runtimes`.
 */
export class InstallReadings {
  readonly #entries = new Map<string, Entry>();
  /** The reading under way per key. A {@link reread} replaces it, and the replaced one's answer is dropped: it may predate the install. */
  readonly #running = new Map<string, object>();
  readonly #deps: InstallReadingsDeps;

  constructor(deps: InstallReadingsDeps) {
    this.#deps = deps;
  }

  read(key: string): HarnessInstallReading | undefined {
    if (!this.#deps.keys().includes(key)) return undefined;
    const held = this.#entries.get(key);
    if (!this.#running.has(key) && (held === undefined || this.#deps.now() - held.at >= ttl(held.reading)))
      void this.#refresh(key);
    return held?.reading;
  }

  /** Reads `key` anew and answers when that reading is held (or its deadline passed): what an install just changed is seen at once. */
  async reread(key: string): Promise<void> {
    if (this.#deps.keys().includes(key)) await this.#refresh(key);
  }

  #refresh(key: string): Promise<void> {
    const harness = this.#deps.harness(key);
    if (harness === undefined) return Promise.resolve();
    const run = {};
    this.#running.set(key, run);
    const { promise: held, resolve: done } = Promise.withResolvers<void>();
    let settled = false;
    let cancel: (() => void) | undefined;
    const finish = (reading: HarnessInstallReading): void => {
      if (settled) return;
      settled = true;
      cancel?.();
      if (this.#running.get(key) === run) {
        this.#entries.set(key, { reading, at: this.#deps.now() });
        this.#running.delete(key);
      }
      done();
    };
    cancel = this.#deps.after?.(INSTALL_DEADLINE_MS, () =>
      finish({ found: false, reason: 'did not answer in time, so it is read as not installed' }),
    );
    // Deferred a tick so even a synchronous start inside discover() is never on the caller's stack.
    void Promise.resolve()
      .then(async () => await harness.discover())
      .then(
        found =>
          finish(
            found.found
              ? { found: true, version: found.version.slice(0, MAX_VERSION) }
              : { found: false, reason: found.reason.slice(0, MAX_REASON) },
          ),
        () => finish({ found: false, reason: 'could not be checked' }),
      );
    return held;
  }
}

const ttl = (reading: HarnessInstallReading): number => (reading.found ? INSTALL_FOUND_TTL_MS : INSTALL_MISSING_TTL_MS);
