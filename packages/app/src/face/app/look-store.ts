/**
 * WHICH LOOK THIS DEVICE USES (piece 7, 1b): the face the person chose, the one before it, and the three marks that bring the
 * app back to the Normal look when something went wrong. Kept in THIS device's storage only: never sent, never synced, never
 * read by a ferret. The device keeps the whole text of the file, so the face works at once and offline.
 *
 * ONLY A PRESS CHANGES IT: `choose` is called by the line under a preview (Conversation's button) and by "Try again";
 * nothing here runs on mount, on reload or because another device chose.
 *
 * THE WAY BACK, in the order `decideStart` reads it (p7-verdict.md, "For lane B"):
 *  1. `/look` was opened: Normal look, and the address is cleaned up by the caller;
 *  2. the mark "a face is starting" was found: the last start did not end well: Normal look and a sentence that asks;
 *  3. the app was opened three times within a minute: Normal look and a sentence;
 *  4. the person chose Normal look from the corner: stays Normal until they press Try again or choose a face.
 *
 * Plain functions over an injected storage and clock: a test hands both in.
 */
import { readFaceFile } from '../../fy-render/bounds.ts';

/** One key, one JSON document, version in the name. */
export const LOOK_KEY = 'fy.face.look.v1';
/** The mark "a face is on": set before the frame is mounted and refreshed every 2 s by a living window; taken away at an orderly goodbye. */
export const STARTING_KEY = 'fy.face.starting.v1';
/** A mark younger than this was written by a window that is alive: a second window must not blame it. */
export const MARK_ALIVE_MS = 5_000;
/** A living window writes the mark again this often. */
export const MARK_REFRESH_MS = 2_000;
/** The last three starts of the app with a face on, as instants. */
export const OPENS_KEY = 'fy.face.opens.v1';
/** The computer (its id in this device's list) the look was chosen on: the look goes when that computer is no longer paired. */
export const COMPUTER_KEY = 'fy.face.computer.v1';

/** Three opens within this long mean "something is wrong with this look". */
export const OPENS_WINDOW_MS = 60_000;
const OPENS_LIMIT = 3;

/** The part of a browser's storage this uses; `Storage` fits. */
export interface LookStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface Look {
  /** The text of the face file in use or kept, as chosen. */
  readonly file: string;
  /** The text of the face (or none) that was in use before this one: what Undo goes back to. */
  readonly previous?: string;
  /** Normal look is showing; the face is kept so "Try again" has something to try. */
  readonly off: boolean;
}

/** Why the start went to the Normal look, for the sentence the person reads. */
export type StartNote = 'did-not-end-well' | 'opened-three-times' | 'address';

export type Start =
  | { readonly mode: 'normal'; readonly note?: StartNote }
  | { readonly mode: 'face'; readonly file: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A stored look, or `undefined` when the value is missing, damaged, foreign or a file this app no longer reads. */
export function parseLook(raw: string | null): Look | undefined {
  if (raw === null) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const { file, previous, off } = value;
  if (typeof file !== 'string' || !readFaceFile(file).ok) return undefined;
  if (previous !== undefined && (typeof previous !== 'string' || !readFaceFile(previous).ok)) return undefined;
  if (typeof off !== 'boolean') return undefined;
  return { file, off, ...(previous === undefined ? {} : { previous }) };
}

const guarded = <T>(run: () => T, otherwise: T): T => {
  try {
    return run();
  } catch {
    // A browser that refuses storage (private mode, quota, a privacy setting) is a look that does not survive a reload.
    return otherwise;
  }
};

export class LookStore {
  /** What this page holds when the browser refuses to keep it. */
  private held: { look: Look | undefined } | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly storage: LookStorage | undefined,
    private readonly now: () => number,
    /** The number of THIS tab (kept in its session storage: it outlives a reload and a crash of the tab, and another window has its own). */
    private readonly tab: () => string = () => '',
  ) {}

  /** The look kept on this device, or `undefined`: no face was ever chosen. */
  look(): Look | undefined {
    if (this.held !== undefined) return this.held.look;
    if (this.storage === undefined) return undefined;
    const storage = this.storage;
    return guarded(() => parseLook(storage.getItem(LOOK_KEY)), undefined);
  }

  /** What the app shows now: the face, or `undefined` for the Normal look. */
  active(): string | undefined {
    const look = this.look();
    return look === undefined || look.off ? undefined : look.file;
  }

  /**
   * THE ONE WAY A FACE BECOMES THE LOOK: a person pressed **Use this look**. A file this app cannot read changes nothing.
   * Returns whether it was taken.
   */
  choose(file: string): boolean {
    if (!readFaceFile(file).ok) return false;
    const before = this.look();
    // The look before is the face in use, or none when Normal look was showing: Undo goes back to exactly that.
    const previous = before === undefined || before.off ? undefined : before.file;
    // The computer of each file goes with it: the one in use becomes the one before, the new one is set by `keepComputer`.
    const computers = this.computers();
    this.putComputers(
      previous === undefined ? {} : { ...(computers.file === undefined ? {} : { previous: computers.file }) },
    );
    this.write({ file, off: false, ...(previous === undefined ? {} : { previous }) });
    return true;
  }

  /** **Undo**: the face before this one, or the Normal look when there was none. */
  undo(): void {
    const look = this.look();
    if (look === undefined) return;
    if (look.previous !== undefined) {
      const computers = this.computers();
      this.putComputers(computers.previous === undefined ? {} : { file: computers.previous });
      this.write({ file: look.previous, off: false });
    } else this.write({ file: look.file, off: true });
  }

  /** The corner's **Normal look**, and every automatic way back: the face stays kept, only off. */
  turnOff(): void {
    const look = this.look();
    if (look === undefined || look.off) return;
    this.write({ ...look, off: true });
  }

  /** "Try again" and "Use again": the kept face is the look once more. */
  turnOn(): void {
    const look = this.look();
    if (look === undefined || !look.off) return;
    this.write({ ...look, off: false });
  }

  /** Forget everything (Settings, a test): no face is kept. */
  clear(): void {
    this.write(undefined);
    this.drop(COMPUTER_KEY);
    this.markEnded();
    this.forgetOpens();
  }

  // The computer the look came from ─────────────────────────────────────────────────────────────────────────────────

  /** The computers (ids of this device's own list) the kept look and the one before it were chosen on, when they were known. */
  computers(): { readonly file?: string; readonly previous?: string } {
    const raw = this.get(COMPUTER_KEY);
    if (raw === null) return {};
    try {
      const value: unknown = JSON.parse(raw);
      if (!isRecord(value)) return {};
      const id = (word: unknown): string | undefined =>
        typeof word === 'string' && word !== '' && word.length <= 128 ? word : undefined;
      const file = id(value.file);
      const previous = id(value.previous);
      return { ...(file === undefined ? {} : { file }), ...(previous === undefined ? {} : { previous }) };
    } catch {
      return {};
    }
  }

  /** The id of the computer the kept look was chosen on, when it was known. */
  computer(): string | undefined {
    return this.computers().file;
  }

  private putComputers(next: { readonly file?: string; readonly previous?: string }): void {
    if (next.file === undefined && next.previous === undefined) this.drop(COMPUTER_KEY);
    else this.put(COMPUTER_KEY, JSON.stringify(next));
  }

  /** Kept beside the look when it is chosen (nothing when no computer was in front). */
  keepComputer(id: string | undefined): void {
    const { previous } = this.computers();
    this.putComputers({
      ...(id === undefined || id === '' ? {} : { file: id.slice(0, 128) }),
      ...(previous === undefined ? {} : { previous }),
    });
  }

  /**
   * The look goes when its computer is not in `paired` any more; says whether it went. The look before it (Undo) goes alone when ITS
   * computer is gone. A look with no known computer stays.
   */
  forgetIfGone(paired: readonly string[]): boolean {
    const look = this.look();
    if (look === undefined) return false;
    const computers = this.computers();
    if (computers.file !== undefined && !paired.includes(computers.file)) {
      this.clear();
      return true;
    }
    if (look.previous !== undefined && computers.previous !== undefined && !paired.includes(computers.previous)) {
      this.write({ file: look.file, off: look.off });
      this.putComputers(computers.file === undefined ? {} : { file: computers.file });
    }
    return false;
  }

  // The mark "a face is starting" ────────────────────────────────────────────────────────────────────────────────────

  /** Set BEFORE the frame is mounted. */
  markStarting(): void {
    this.put(STARTING_KEY, `${this.tab()}|${this.now()}`);
  }

  /** Taken away at an orderly goodbye: the Normal look, another look, the page going, the app going to the background. */
  markEnded(): void {
    this.drop(STARTING_KEY);
  }

  /**
   * A mark that was never taken away. The mark of THIS tab is blamed however young (a face that ate the memory and a phone that reloads the
   * page by itself); the mark of another tab that a living window wrote a moment ago is that window's own and is not blamed (two windows
   * side by side); an older one of another tab is blamed.
   */
  private marked(): boolean {
    const raw = this.get(STARTING_KEY);
    if (raw === null) return false;
    const cut = raw.indexOf('|');
    const writer = cut < 0 ? '' : raw.slice(0, cut);
    const at = Number(cut < 0 ? raw : raw.slice(cut + 1));
    if (writer === this.tab()) return true;
    return !(Number.isFinite(at) && this.now() - at >= 0 && this.now() - at < MARK_ALIVE_MS);
  }

  // The opens ────────────────────────────────────────────────────────────────────────────────────────────────────────

  private recordOpen(): boolean {
    const at = this.now();
    const earlier = this.readOpens().filter(instant => instant <= at && at - instant < OPENS_WINDOW_MS);
    const opens = [...earlier, at].slice(-OPENS_LIMIT);
    this.put(OPENS_KEY, JSON.stringify(opens));
    return opens.length >= OPENS_LIMIT;
  }

  private readOpens(): number[] {
    const raw = this.get(OPENS_KEY);
    if (raw === null) return [];
    try {
      const value: unknown = JSON.parse(raw);
      return Array.isArray(value) ? value.filter((entry): entry is number => Number.isFinite(entry)) : [];
    } catch {
      return [];
    }
  }

  private forgetOpens(): void {
    this.drop(OPENS_KEY);
  }

  // The start ────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * What the app opens in. It also moves the state on: a bad start turns the face off (so the NEXT start is normal too,
   * until the person presses Try again), the mark is taken away once read, and a start with a face on is counted.
   */
  decideStart(pathname: string): Start {
    const look = this.look();
    const wasMarked = this.marked();
    this.markEnded();
    if (pathname === '/look') {
      this.turnOff();
      return { mode: 'normal', note: 'address' };
    }
    if (look === undefined || look.off) return { mode: 'normal' };
    if (wasMarked) {
      this.turnOff();
      return { mode: 'normal', note: 'did-not-end-well' };
    }
    if (this.recordOpen()) {
      this.turnOff();
      this.forgetOpens();
      return { mode: 'normal', note: 'opened-three-times' };
    }
    return { mode: 'face', file: look.file };
  }

  // The store itself ─────────────────────────────────────────────────────────────────────────────────────────────────

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private write(look: Look | undefined): void {
    const storage = this.storage;
    const kept =
      storage !== undefined &&
      guarded(() => {
        if (look === undefined) storage.removeItem(LOOK_KEY);
        else storage.setItem(LOOK_KEY, JSON.stringify(look));
        return true;
      }, false);
    // The page holds the look itself only when the browser would not keep it.
    this.held = kept ? undefined : { look };
    for (const listener of [...this.listeners]) listener();
  }

  private get(key: string): string | null {
    const storage = this.storage;
    return storage === undefined ? null : guarded(() => storage.getItem(key), null);
  }

  private put(key: string, value: string): void {
    const storage = this.storage;
    if (storage !== undefined) guarded(() => storage.setItem(key, value), undefined);
  }

  private drop(key: string): void {
    const storage = this.storage;
    if (storage !== undefined) guarded(() => storage.removeItem(key), undefined);
  }
}
