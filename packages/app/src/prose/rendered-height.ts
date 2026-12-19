/**
 * SOLE OWNER of the `fy-work-height-v1` browser-storage key: the height a Work document was LAST DRAWN at on this device, so a
 * revisit holds its box at that height while its text is still being read (the Durian worker answers after the first paint; the
 * plain text drawn meanwhile is another height than the document) and nothing below it moves.
 *
 * A device's own fact, never the daemon's: it is a measurement of this reader's screen, like a pane's width, so it never travels.
 * Memory first: the heights are read from storage once, and every write goes to both, so two views of one document agree whatever
 * storage does; storage that is denied or full is an ordinary browser condition (the memory still serves this visit). BOUNDED:
 * only the `MAX_ENTRIES` most recently drawn documents are kept, and an entry that is not a sane height is ignored.
 *
 * A document never drawn here at this width has no height to hold: its FIRST view on a cold worker may settle once. That is the declared limit
 * (docs/hypermedia.md, "Work text"), not something to paper over with a guess.
 */
import { z } from 'zod';

/**
 * The key a document's height is kept under: the document and the WIDTH it was drawn at (whole CSS px). The same words are another
 * height on another width, so a width never seen before has no height to hold, and one remembered at 844 px is never held at 390.
 */
export const heightKey = (document: string, width: number): string => `${document}\u0000${String(Math.round(width))}`;

/** The sole browser-storage key for the remembered heights. */
export const RENDERED_HEIGHT_KEY = 'fy-work-height-v1';
/** The most documents remembered; the least recently drawn one goes first. */
export const MAX_ENTRIES = 200;
/** The tallest height remembered (CSS px): past this a document is a wall of text and a held box would only hide it. */
export const MAX_HEIGHT = 20_000;

const HeightsSchema = z.record(z.string(), z.number().finite().positive().max(MAX_HEIGHT));

export interface HeightStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The device's browser storage, or nothing where it is denied (a private window, a sandboxed frame). */
export const browserHeightStorage = (): HeightStorage | undefined => {
  try {
    const candidate = (globalThis as { localStorage?: HeightStorage }).localStorage;
    return candidate && typeof candidate.getItem === 'function' && typeof candidate.setItem === 'function'
      ? candidate
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * A short key for a text, for a document that has no name of its own: a box is as tall as its words make it, so a revisit to the same
 * words finds its height wherever they sat. FNV-1a over the UTF-16 units: a decoration of a key, never an identity, so a collision
 * costs one box a wrong minimum height until it is drawn.
 */
export const textKey = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return `~${(hash >>> 0).toString(36)}.${String(text.length)}`;
};

export class RenderedHeights {
  readonly #storage: HeightStorage | undefined;
  /** Insertion order is recency order: a remembered key is re-inserted last. */
  #heights: Map<string, number> | undefined;

  constructor(storage: HeightStorage | undefined) {
    this.#storage = storage;
  }

  /** The height `key` was last drawn at, or nothing when it never was here. */
  get(key: string): number | undefined {
    return this.#load().get(key);
  }

  /** Remembers that `key` was drawn `height` px tall (to a hundredth). Nothing that is not a sane height is kept. */
  remember(key: string, height: number): void {
    // To a hundredth of a pixel: a whole pixel per box, summed over a page of boxes, is a shift the reader can see.
    const rounded = Math.round(height * 100) / 100;
    if (!Number.isFinite(rounded) || rounded <= 0 || rounded > MAX_HEIGHT) return;
    const heights = this.#load();
    // The same height drawn again changes nothing, unless it is not the most recent: being drawn again IS recency (an equal height must still outlive older ones).
    if (heights.get(key) === rounded && [...heights.keys()].at(-1) === key) return;
    heights.delete(key);
    heights.set(key, rounded);
    for (const oldest of heights.keys()) {
      if (heights.size <= MAX_ENTRIES) break;
      heights.delete(oldest);
    }
    try {
      this.#storage?.setItem(RENDERED_HEIGHT_KEY, JSON.stringify(Object.fromEntries(heights)));
    } catch {
      // Storage denied or full: this visit still has it from memory, and the next one settles once.
    }
  }

  /** Forgets every remembered height, in memory and in storage: a device whose storage was cleared, and a test that must start from none. */
  reset(): void {
    this.#heights = new Map();
    try {
      this.#storage?.setItem(RENDERED_HEIGHT_KEY, '{}');
    } catch {
      // Storage denied: there is nothing in it to forget.
    }
  }

  #load(): Map<string, number> {
    if (this.#heights !== undefined) return this.#heights;
    let known: Record<string, number> = {};
    try {
      const raw = this.#storage?.getItem(RENDERED_HEIGHT_KEY);
      const parsed = raw === null || raw === undefined ? undefined : HeightsSchema.safeParse(JSON.parse(raw));
      if (parsed?.success) known = parsed.data;
    } catch {
      // Unreadable storage is the same as none.
    }
    this.#heights = new Map(Object.entries(known).slice(-MAX_ENTRIES));
    return this.#heights;
  }
}

/** This device's one store of heights, over the browser's own storage. */
export const deviceHeights = new RenderedHeights(browserHeightStorage());
