import { z } from 'zod';
import { FAVICON_MAX_URL_CHARS, faviconUrlOf } from './favicon.ts';

/**
 * A BROWSER IDENTITY'S MEMORY OF PAGE ICONS, per origin (unified tabs, part 2).
 *
 * Chrome fetches a page's icon once and then keeps it, so a later visit to the same site makes no request the worker could read.
 * This remembers every icon the worker handed on, so a later page on that origin shows it with ZERO requests; a tab is a globe
 * with its reason only when this identity never showed that origin's icon.
 *
 * - **Per identity, never shared.** One memory (and one state file, `icons/<identity>.json`, `PAGE_ICONS_FILE`) per
 *   identity; a stealth or proxied identity's origins never reach another identity's tabs or file.
 * - **Only checked bytes.** An icon is remembered only after `faviconUrlOf` rebuilt it from bytes that passed every check, and the
 *   file is checked the same way on the way back in (a hand-edited file cannot smuggle anything), so a stored value is at most one
 *   `data:` URL of at most {@link FAVICON_MAX_URL_CHARS} characters.
 * - **Bounded.** At most {@link ICON_MEMORY_MAX_ORIGINS} origins, the least recently used forgotten first.
 * - **Profile pages only.** A page that is not attested to be in the identity's own profile (an incognito or secure ferret's page,
 *   or one whose context is unknown) neither adds to nor reads from the memory: what such a page visited is not written down.
 * - **Nothing the status would hide.** The memory is written to the ordinary identity state file, so a value that the response
 *   redaction would change (a known secret inside an icon address, or inside the ORIGIN it is kept under) is never written. The
 *   decision is the status's own (`scope.text(x) === x`, `admittedBy`, `daemon/index.ts`) and is taken over the origin AND the icon
 *   of a pair, at three places: before a pair is remembered, before a remembered one is shown, and at the persistence boundary:
 *   EVERY flush re-checks every entry and writes only those that still pass (so a value the redaction learns later leaves the file at
 *   the next flush, whichever origin caused it). A fresh icon that is denied also evicts the copy stored for its origin at once,
 *   and a decision that fails refuses (the flush then writes nothing at all).
 * - **Owner-only file** (`0600`, through `kernel.state`), written whole after a change; nothing is written for a read.
 */
export const ICON_MEMORY_MAX_ORIGINS = 500;

/** How long to wait before each retry of a save that failed; after the last one the rewrite stays pending until the next status touches the memory. */
export const ICON_MEMORY_RETRY_MS = [1_000, 5_000, 30_000] as const;

/** The redaction decision for pairs of (origin, icon): one verdict each, true when the status would show both unchanged. */
export type IconAdmission = (pairs: readonly (readonly [string, string])[]) => Promise<readonly boolean[]>;

/** How a failed save is tried again: the delays, and the clock that runs them (the daemon's `kernel.clock.after`; no timer without one). */
export interface IconRetry {
  readonly delaysMs: readonly number[];
  after(delayMs: number, run: () => void): unknown;
}

/** Where the memory is kept: the file adapter in production, a fake in a test. */
export interface IconMemoryPorts {
  /** The saved document, as parsed JSON; `undefined` when there is none or it cannot be read. */
  load(): Promise<unknown>;
  save(document: unknown): Promise<void>;
}

const DocumentSchema = z.object({ icons: z.record(z.string(), z.string()) });

/** `https://site.test` for an `http(s)` page address, else `undefined`. */
export function originOf(address: unknown): string | undefined {
  if (typeof address !== 'string') return undefined;
  try {
    const url = new URL(address);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The admission decision of the status itself: a text the redaction would change is neither written nor shown (`pages/acts.ts` omits
 * it). One read for all the pairs, each text through the sliced door when the vault has one.
 */
export function admittedBy(redaction: {
  read<T>(
    fn: (scope: { text(s: string): string; textAsync?(s: string): Promise<string> }) => T | Promise<T>,
  ): Promise<T>;
}): IconAdmission {
  return async pairs =>
    await redaction.read(async scope => {
      const same = async (text: string): Promise<boolean> =>
        (scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text)) === text;
      const verdicts: boolean[] = [];
      for (const [origin, favicon] of pairs) verdicts.push((await same(origin)) && (await same(favicon)));
      return verdicts;
    });
}

export class IconMemory {
  readonly #icons = new Map<string, string>();
  readonly #loaded: Promise<void>;
  #dirty = false;
  #saving = false;
  #failures = 0;
  #retrying = false;

  /**
   * `admit` is the redaction decision for origin / icon pairs: for each, true when the status would show both exactly as they
   * are. Absent, every pair is admitted (a test). An answer that throws or is not one verdict per pair counts as no for all.
   */
  constructor(
    private readonly ports: IconMemoryPorts,
    private readonly admit: IconAdmission = async pairs => pairs.map(() => true),
    private readonly retry: IconRetry = { delaysMs: ICON_MEMORY_RETRY_MS, after: () => undefined },
  ) {
    this.#loaded = this.#load();
  }

  /** The verdict of the redaction decision for each pair, failing closed. */
  async #verdicts(pairs: readonly (readonly [string, string])[]): Promise<readonly boolean[]> {
    try {
      const answer = await this.admit(pairs);
      return answer.length === pairs.length ? answer.map(verdict => verdict === true) : pairs.map(() => false);
    } catch {
      return pairs.map(() => false);
    }
  }

  /** Whether the pair may be written to, or shown from, this memory: the redaction decision over the origin AND the icon. */
  async admits(origin: string, favicon: string): Promise<boolean> {
    return (await this.#verdicts([[origin, favicon]]))[0] === true;
  }

  /** `origin` is forgotten (and so out of the file at the next save). */
  forget(origin: string): void {
    // Already gone from memory but a rewrite is still pending (a save failed): the file may still hold it, so try again now.
    if (this.#icons.delete(origin)) this.#dirty = true;
    if (this.#dirty) void this.#flush();
  }

  /** Resolves once the saved memory has been read (never rejects). */
  async ready(): Promise<void> {
    await this.#loaded;
  }

  /** The icon last shown for `origin`, as a checked `data:` URL; the origin becomes the most recently used. */
  recall(origin: string): string | undefined {
    const icon = this.#icons.get(origin);
    if (icon === undefined) return undefined;
    this.#icons.delete(origin);
    this.#icons.set(origin, icon);
    return icon;
  }

  /** `favicon` was shown for `origin`. Ignored unless it is exactly a checked icon and the origin is an `http(s)` origin. */
  remember(origin: string, favicon: string): void {
    if (originOf(origin) !== origin || faviconUrlOf(favicon) !== favicon) return;
    const same = this.#icons.get(origin) === favicon;
    this.#icons.delete(origin);
    this.#icons.set(origin, favicon);
    for (const oldest of this.#icons.keys()) {
      if (this.#icons.size <= ICON_MEMORY_MAX_ORIGINS) break;
      this.#icons.delete(oldest);
      this.#dirty = true;
    }
    if (!same) this.#dirty = true;
    void this.#flush();
  }

  async #load(): Promise<void> {
    const saved = DocumentSchema.safeParse(await this.ports.load().catch(() => undefined));
    if (!saved.success) return;
    for (const [origin, favicon] of Object.entries(saved.data.icons)) {
      if (originOf(origin) === origin && faviconUrlOf(favicon) === favicon) this.#icons.set(origin, favicon);
    }
    for (const oldest of this.#icons.keys()) {
      if (this.#icons.size <= ICON_MEMORY_MAX_ORIGINS) break;
      this.#icons.delete(oldest);
    }
  }

  /**
   * Saves the memory whole when it changed; one save at a time, so a burst of changes is one write after the one in flight. EVERY
   * save first re-checks every entry (origin and icon) with the redaction decision and writes only those that pass.
   */
  async #flush(): Promise<void> {
    await this.#loaded;
    if (this.#saving || !this.#dirty) return;
    this.#saving = true;
    try {
      while (this.#dirty) {
        this.#dirty = false;
        const entries = [...this.#icons.entries()];
        const verdicts = await this.#verdicts(entries);
        entries.forEach(([origin, icon], index) => {
          if (verdicts[index] !== true && this.#icons.get(origin) === icon) this.#icons.delete(origin);
        });
        const saved = await this.ports
          .save({ icons: Object.fromEntries(entries.filter((_entry, index) => verdicts[index] === true)) })
          .then(
            () => true,
            () => false,
          );
        if (saved) {
          this.#failures = 0;
          continue;
        }
        // The file was NOT rewritten, so what was dropped from memory may still be in it: the rewrite stays pending (dirty) until a
        // save succeeds, retried after a growing delay a bounded number of times, and by any later status that touches the memory.
        this.#dirty = true;
        const delay = this.retry.delaysMs[this.#failures];
        this.#failures += 1;
        if (delay !== undefined && !this.#retrying) {
          this.#retrying = true;
          this.retry.after(delay, () => {
            this.#retrying = false;
            void this.#flush();
          });
        }
        break;
      }
    } finally {
      this.#saving = false;
    }
  }
}

interface PageRecord {
  readonly url?: unknown;
  readonly faviconWithheld?: unknown;
  readonly incognito?: unknown;
  readonly favicon?: unknown;
  readonly faviconWhy?: unknown;
}

/**
 * The worker's reply with each profile page's icon filled from, and added to, `memory`: an icon the worker sent is remembered for
 * its origin; a page with none gets the one remembered (and no reason). Returns the same value when it is no page list, and
 * never throws: whatever it cannot read is passed on untouched for the normaliser to judge.
 */
export async function withRememberedIcons(raw: unknown, memory: IconMemory): Promise<unknown> {
  if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as { pages?: unknown }).pages)) return raw;
  const pages: unknown[] = [];
  for (const item of (raw as { pages: unknown[] }).pages) pages.push(await withRememberedIcon(item, memory));
  return { ...(raw as Record<string, unknown>), pages };
}

async function withRememberedIcon(item: unknown, memory: IconMemory): Promise<unknown> {
  if (typeof item !== 'object' || item === null) return item;
  const page = item as PageRecord;
  // The worker withheld this page's icon (a sensitive value is held in its context): nothing is remembered, nothing is recalled.
  if (page.faviconWithheld === true) return item;
  const origin = page.incognito === false ? originOf(page.url) : undefined;
  if (origin === undefined) return item;
  const own = faviconUrlOf(page.favicon);
  if (own !== undefined) {
    // A denied fresh icon also evicts the copy stored for its origin, at once (the flush then rewrites the file without it).
    if (await memory.admits(origin, own)) memory.remember(origin, own);
    else memory.forget(origin);
    return item;
  }
  const remembered = memory.recall(origin);
  if (remembered === undefined) return item;
  if (!(await memory.admits(origin, remembered))) {
    memory.forget(origin);
    return item;
  }
  const { faviconWhy: _why, ...rest } = item as Record<string, unknown>;
  return { ...rest, favicon: remembered };
}
