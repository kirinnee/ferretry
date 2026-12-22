import { FAVICON_MAX_URL_CHARS, faviconUrlOf } from './favicon.ts';

/**
 * A BROWSER IDENTITY'S MEMORY OF PAGE ICONS, per origin, IN RAM ONLY (unified tabs, part 2).
 *
 * Chrome fetches a page's icon once and then keeps it, so a later visit to the same site makes no request the worker could read.
 * This remembers the icons the worker handed on, so a later page on that origin shows one with ZERO requests; a tab is a globe
 * with its reason only when this identity has not shown that origin's icon since the daemon started.
 *
 * - **RAM only: nothing is ever written to disk.** There is no file, no flush and no retry, so no value the status would hide can
 *   linger in an identity's state. The price: after a daemon restart the memory is empty; the worker then reads the icon Chrome keeps in its own
 *   profile (`adapters/favicon-store.ts`), and a tab is a globe only when Chrome has none either.
 * - **Per identity, never shared.** One memory per identity; a stealth or proxied identity's origins never reach another
 *   identity's tabs.
 * - **Only checked bytes.** An icon is remembered only after `faviconUrlOf` rebuilt it from bytes that passed every check, so a
 *   stored value is at most one `data:` URL of at most {@link FAVICON_MAX_URL_CHARS} characters.
 * - **Bounded.** At most {@link ICON_MEMORY_MAX_ORIGINS} origins, the least recently used forgotten first.
 * - **Profile pages only.** A page that is not attested to be in the identity's own profile (an incognito or secure ferret's page,
 *   or one whose context is unknown) neither adds to nor reads from the memory.
 * - **Nothing the status would hide.** The decision is the status's own (`scope.text(x) === x`, {@link admittedBy},
 *   `daemon/index.ts`), taken over the origin AND the icon of a pair before it is remembered and before a remembered one is shown;
 *   a fresh icon that is denied also evicts the copy remembered for its origin, and a decision that fails refuses.
 * - **Nothing from a protected page.** A page the worker withheld its icon from (its context holds a native password or code) is
 *   neither remembered nor recalled for.
 */
export const ICON_MEMORY_MAX_ORIGINS = 500;

/** The redaction decision for one origin / icon pair: true when the status would show both exactly as they are. */
export type IconAdmission = (origin: string, favicon: string) => Promise<boolean>;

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

export class IconMemory {
  readonly #icons = new Map<string, string>();

  /** `admit` is the redaction decision for a pair. Absent, every checked pair is admitted (a test). A throw counts as no. */
  constructor(private readonly admit: IconAdmission = async () => true) {}

  /** Whether the pair may be remembered, or shown from this memory: the redaction decision over origin AND icon, failing closed. */
  async admits(origin: string, favicon: string): Promise<boolean> {
    try {
      return (await this.admit(origin, favicon)) === true;
    } catch {
      return false;
    }
  }

  /** `origin` is forgotten. */
  forget(origin: string): void {
    this.#icons.delete(origin);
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
    this.#icons.delete(origin);
    this.#icons.set(origin, favicon);
    for (const oldest of this.#icons.keys()) {
      if (this.#icons.size <= ICON_MEMORY_MAX_ORIGINS) break;
      this.#icons.delete(oldest);
    }
  }
}

/**
 * The admission decision of the status itself: a text the redaction would change is neither remembered nor shown (`pages/acts.ts`
 * omits it). Each text goes through the sliced door when the vault has one.
 */
export function admittedBy(redaction: {
  read<T>(
    fn: (scope: { text(s: string): string; textAsync?(s: string): Promise<string> }) => T | Promise<T>,
  ): Promise<T>;
}): IconAdmission {
  return async (origin, favicon) =>
    await redaction.read(async scope => {
      const same = async (text: string): Promise<boolean> =>
        (scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text)) === text;
      return (await same(origin)) && (await same(favicon));
    });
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
  // The worker withheld this page's icon (its context is protected): nothing is remembered, nothing is recalled.
  if (page.faviconWithheld === true) return item;
  const origin = page.incognito === false ? originOf(page.url) : undefined;
  if (origin === undefined) return item;
  const own = faviconUrlOf(page.favicon);
  if (own !== undefined) {
    // A denied fresh icon also evicts the copy remembered for its origin.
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
