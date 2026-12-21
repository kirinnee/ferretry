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
 *   redaction would change (a known secret inside an icon address) is never written: {@link IconMemory.admits} asks the SAME decision
 *   the status route takes (`scope.text(icon) === icon`, `daemon/index.ts`), before an icon is remembered and again before a
 *   remembered one is shown, and one that no longer passes is forgotten (and so rewritten out of the file).
 * - **Owner-only file** (`0600`, through `kernel.state`), written whole after a change; nothing is written for a read.
 */
export const ICON_MEMORY_MAX_ORIGINS = 500;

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

/** The admission decision of the status itself: an icon the redaction would change is neither written nor shown (`pages/acts.ts` omits it). */
export function admittedBy(redaction: {
  read<T>(fn: (scope: { text(s: string): string }) => T | Promise<T>): Promise<T>;
}) {
  return async (favicon: string): Promise<boolean> => await redaction.read(scope => scope.text(favicon) === favicon);
}

export class IconMemory {
  readonly #icons = new Map<string, string>();
  readonly #loaded: Promise<void>;
  #dirty = false;
  #saving = false;

  /**
   * `admit` is the redaction decision for one icon: true when the status would show it exactly as it is. Absent, every checked
   * icon is admitted (a test); it failing counts as no.
   */
  constructor(
    private readonly ports: IconMemoryPorts,
    private readonly admit: (favicon: string) => Promise<boolean> = async () => true,
  ) {
    this.#loaded = this.#load();
  }

  /** Whether `favicon` may be written to, or shown from, this memory: the redaction decision, failing closed. */
  async admits(favicon: string): Promise<boolean> {
    try {
      return (await this.admit(favicon)) === true;
    } catch {
      return false;
    }
  }

  /** `origin` is forgotten (and so out of the file at the next save). */
  forget(origin: string): void {
    if (!this.#icons.delete(origin)) return;
    this.#dirty = true;
    void this.#flush();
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

  /** Saves the memory whole when it changed; one save at a time, so a burst of changes is one write after the one in flight. */
  async #flush(): Promise<void> {
    await this.#loaded;
    if (this.#saving || !this.#dirty) return;
    this.#saving = true;
    try {
      while (this.#dirty) {
        this.#dirty = false;
        await this.ports.save({ icons: Object.fromEntries(this.#icons) }).catch(() => undefined);
      }
    } finally {
      this.#saving = false;
    }
  }
}

interface PageRecord {
  readonly url?: unknown;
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
  const origin = page.incognito === false ? originOf(page.url) : undefined;
  if (origin === undefined) return item;
  const own = faviconUrlOf(page.favicon);
  if (own !== undefined) {
    if (await memory.admits(own)) memory.remember(origin, own);
    return item;
  }
  const remembered = memory.recall(origin);
  if (remembered === undefined) return item;
  if (!(await memory.admits(remembered))) {
    memory.forget(origin);
    return item;
  }
  const { faviconWhy: _why, ...rest } = item as Record<string, unknown>;
  return { ...rest, favicon: remembered };
}
