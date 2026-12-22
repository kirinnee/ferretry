/**
 * THE DRAFTS OF ONE FERRET'S FILES: what a person has typed and not yet saved, kept for as long as the workspace lives, and
 * on this device across the app being killed.
 *
 * A draft must outlive the pane that shows it: the Files pane unmounts when a phone closes its sheet or another tab takes
 * the screen, and a save in flight must still land and still be heard. It must also outlive the WORKSPACE: picking another
 * ferret in the drawer or pressing Back replaces the workspace without asking anybody (only some links ask), so a draft held by the
 * workspace would go with it. So the registry is a plain store in PAGE MEMORY, per daemon client and ferret (`draftsFor`), and
 * the save runs here, not in a component. Coming back to the ferret finds the draft; the page warns before a reload or a closed
 * tab while any is unsaved.
 *
 * iOS kills a backgrounded app without asking, so a draft that differs from its file is ALSO kept on the device, sealed
 * (`@ferretry/app`'s draft door: `storage/held-drafts.ts`, rules in docs/security/held-drafts.md): written about
 * half a second after typing stops and at once when the page is hidden, deleted the moment it is saved, discarded, replaced by
 * their text, or equal to the file again. What comes back is decided by the MACHINE, never by the stored row
 * (`file-draft-restore.ts`): the file is read first and nothing of a draft is shown until it answers. A device that cannot keep
 * a draft (a private window, a full disk, a draft over 1 MiB) keeps typing as ever and says once that this draft lives only while
 * the page is open. iOS itself may also clear a site's storage after a long time unused.
 *
 * It decides nothing about WHAT a state means (`file-edit-model.ts`) and draws nothing. It does four things: holds the
 * state per path, runs a save and feeds its answer back, keeps and restores the device's copy, and warns the browser while
 * anything is unsaved.
 */
import { fsApi } from './files-api.ts';
import {
  type EditEvent,
  type EditState,
  hasUnsaved,
  lineEndings,
  reduceEdit,
  resumeEdit,
  startEdit,
} from './file-edit-model.ts';
import { daemonOfClient, type DraftDoor, draftDoorOfClient } from '@ferretry/app';
import { removedWords, restoreVerdict } from './file-draft-restore.ts';
import type { FilesScope } from './scope.ts';

interface Draft {
  scope: FilesScope;
  state: EditState;
}

/** A draft the device kept and the machine has confirmed may come back: what the person is offered, until they choose. */
export interface DraftOffer {
  readonly path: string;
  /** When it was last typed (epoch ms). */
  readonly at: number;
  /** The state it resumes as: the editor (unsaved), the conflict view, or the deleted-file words. */
  readonly state: EditState;
}

/** How long typing must stop before the device's copy is written. */
const KEEP_AFTER_MS = 500;

/** The events after which what a draft holds (its base, version or text) changed outside of typing: the device's copy follows at once. */
const KEPT_AT_ONCE: ReadonlySet<EditEvent['type']> = new Set([
  'saved',
  'use-mine',
  'use-theirs',
  'merged',
  'merge-back',
]);

export interface DraftSnapshot {
  readonly drafts: ReadonlyMap<string, EditState>;
  /**
   * How many times each path's disk state changed under a draft (a save landed, the draft ended). A reading view keyed on it
   * reads the file again, so it never shows the text from before a save.
   */
  readonly generations: ReadonlyMap<string, number>;
  /** Drafts the device kept that the machine has confirmed may come back (nothing is here until it has answered). */
  readonly offers: ReadonlyMap<string, DraftOffer>;
  /** One line for each draft that was taken away because this device may no longer read or edit its file. */
  readonly removed: readonly string[];
  /** Paths whose draft the device could not keep: they live while the page is open. */
  readonly unkept: ReadonlySet<string>;
}

const EMPTY: DraftSnapshot = {
  drafts: new Map(),
  generations: new Map(),
  offers: new Map(),
  removed: [],
  unkept: new Set(),
};

export interface DraftRegistryOptions {
  /** How long a save waits for its answer (tests shorten it). */
  readonly deadlineMs?: number;
  /** The clock the device's copy is stamped with. */
  readonly now?: () => number;
  /** How long typing must stop before the device's copy is written. */
  readonly keepAfterMs?: number;
}

export class DraftRegistry {
  readonly #deadlineMs: number | undefined;
  readonly #now: () => number;
  readonly #keepAfterMs: number;

  constructor(options: DraftRegistryOptions | number = {}) {
    const given = typeof options === 'number' ? { deadlineMs: options } : options;
    this.#deadlineMs = given.deadlineMs;
    this.#now = given.now ?? Date.now;
    this.#keepAfterMs = given.keepAfterMs ?? KEEP_AFTER_MS;
  }

  #scope: FilesScope | undefined;
  #offers = new Map<string, DraftOffer>();
  #removed: string[] = [];
  #unkept = new Set<string>();
  #timers = new Map<string, ReturnType<typeof setTimeout>>();
  #hiding: (() => void) | null = null;
  #recovering: Promise<void> | null = null;

  #drafts = new Map<string, Draft>();
  #generations = new Map<string, number>();
  #listeners = new Set<() => void>();
  #snapshot: DraftSnapshot = EMPTY;
  #warning: ((event: BeforeUnloadEvent) => void) | null = null;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly snapshot = (): DraftSnapshot => this.#snapshot;

  /** The client of this daemon changed (the device was paired again): a save goes through the CURRENT one. */
  adopt(scope: FilesScope): void {
    this.#scope = scope;
    for (const draft of this.#drafts.values()) draft.scope = scope;
  }

  /** The device's door for this ferret's daemon, or `undefined` where the shell made none (a test's client, no storage). */
  #door(): { readonly door: DraftDoor; readonly scope: FilesScope } | undefined {
    const scope = this.#scope;
    const door = scope === undefined ? undefined : draftDoorOfClient(scope.client);
    return scope === undefined || door === undefined ? undefined : { door, scope };
  }

  get(path: string): EditState | undefined {
    return this.#drafts.get(path)?.state;
  }

  /** The paths holding text that is not on disk. */
  unsavedPaths(): readonly string[] {
    return [...this.#drafts].filter(([, draft]) => hasUnsaved(draft.state)).map(([path]) => path);
  }

  #publish(): void {
    this.#snapshot = {
      drafts: new Map([...this.#drafts].map(([path, draft]) => [path, draft.state])),
      generations: new Map(this.#generations),
      offers: new Map(this.#offers),
      removed: [...this.#removed],
      unkept: new Set(this.#unkept),
    };
    this.#warnWhileUnsaved();
    for (const listener of this.#listeners) listener();
  }

  /** A reload, a closed tab or a navigation away gets the browser's own prompt while anything is unsaved (read when it fires). */
  #warnWhileUnsaved(): void {
    if (typeof window === 'undefined') return;
    const unsaved = this.unsavedPaths().length > 0;
    if (unsaved && this.#warning === null) {
      this.#warning = event => {
        if (this.unsavedPaths().length === 0) return;
        event.preventDefault();
        event.returnValue = '';
      };
      window.addEventListener('beforeunload', this.#warning);
    } else if (!unsaved && this.#warning !== null) {
      window.removeEventListener('beforeunload', this.#warning);
      this.#warning = null;
    }
  }

  #apply(path: string, event: EditEvent): void {
    const draft = this.#drafts.get(path);
    if (draft === undefined) return;
    const next = reduceEdit(draft.state, event);
    if (next === draft.state) return;
    const before = draft.state;
    draft.state = next;
    if (event.type === 'saved') this.#generations.set(path, (this.#generations.get(path) ?? 0) + 1);
    if (event.type === 'type') this.#keepSoon(path);
    else if (KEPT_AT_ONCE.has(event.type)) void this.#keepNow(path);
    // Typing inside one phase changes only the text, which the editor itself holds: nobody redraws for it.
    if (event.type === 'type' && before.phase === next.phase) return;
    this.#publish();
  }

  /** Starts a draft on a file read just now. A draft already there (a pane that remounted) is kept, never replaced. */
  begin(scope: FilesScope, path: string, content: string, version: string): EditState {
    this.#scope = scope;
    const existing = this.#drafts.get(path);
    if (existing !== undefined) return existing.state;
    const state = startEdit(path, content, version);
    this.#drafts.set(path, { scope, state });
    this.#publish();
    return state;
  }

  /** The editor's text changed. */
  type(path: string, text: string): void {
    this.#apply(path, { type: 'type', text });
  }

  /**
   * Saves what is typed, against the version it was made from. Never throws, never drops the text: every answer is an event.
   * A press while a save is in flight does nothing (the reducer refuses `save-start`).
   */
  async save(path: string): Promise<void> {
    const draft = this.#drafts.get(path);
    if (draft === undefined) return;
    const before = draft.state;
    this.#apply(path, { type: 'save-start' });
    const started = draft.state;
    // Only the press that STARTED the save sends it: a press while one is on its way changes nothing and sends nothing.
    if (started === before || started.phase !== 'saving' || started.sent === undefined) return;
    const outcome = await fsApi.save(draft.scope, path, started.sent, started.version, this.#deadlineMs);
    if (this.#drafts.get(path) !== draft) return;
    switch (outcome.kind) {
      case 'saved':
        this.#apply(path, { type: 'saved', version: outcome.version });
        return;
      case 'changed':
        this.#apply(path, { type: 'changed', current: outcome.current });
        if (outcome.current === null) await this.#readTheirs(path, draft);
        return;
      case 'gone':
        this.#apply(path, { type: 'gone' });
        return;
      case 'refused':
        this.#apply(path, { type: 'refused', note: outcome.note });
        return;
      case 'offline':
        this.#apply(path, { type: 'offline', note: outcome.note });
        return;
    }
  }

  /** The daemon said the file changed but could not hand it over: ask for it, and say so when it cannot be read as text. */
  async #readTheirs(path: string, draft: Draft): Promise<void> {
    try {
      const file = await fsApi.file(draft.scope, path, undefined, undefined);
      if (this.#drafts.get(path) !== draft) return;
      if (file.version !== undefined && file.content !== undefined)
        this.#apply(path, { type: 'theirs-read', current: { content: file.content, version: file.version } });
      else
        this.#apply(path, {
          type: 'refused',
          note: 'The file changed, and what is there now cannot be shown here. Your text is kept.',
        });
    } catch {
      if (this.#drafts.get(path) === draft)
        this.#apply(path, {
          type: 'refused',
          note: 'The file changed, and reading it again failed. Your text is kept; try Save again.',
        });
    }
  }

  /** Use mine: my text, saved against THEIR version, so a change made in between conflicts again. */
  async keepMine(path: string): Promise<void> {
    this.#apply(path, { type: 'use-mine' });
    await this.save(path);
  }

  keepTheirs(path: string): void {
    const theirs = this.#drafts.get(path)?.state.theirs;
    this.#apply(path, { type: 'use-theirs' });
    // Their text with mixed line endings cannot be given back byte for byte by an editor: it is shown read-only, as such a file always is.
    if (theirs != null && lineEndings(theirs.content) === 'mixed') this.drop(path);
  }

  /** Merge by hand begins: the person's own text is remembered in the draft, so Back can return it even after a remount. */
  startMerge(path: string): void {
    this.#apply(path, { type: 'merge-start' });
  }

  /** Back from merging by hand: the person's own text, as it was when the merge began. */
  mergeBack(path: string): void {
    this.#apply(path, { type: 'merge-back' });
  }

  /** Settles once no save of this path is on its way (at once when none is). */
  whenSettled(path: string): Promise<void> {
    if (this.#drafts.get(path)?.state.phase !== 'saving') return Promise.resolve();
    return new Promise(resolve => {
      const stop = this.subscribe(() => {
        if (this.#drafts.get(path)?.state.phase === 'saving') return;
        stop();
        resolve();
      });
    });
  }

  /** Merge by hand: the merged text, saved against THEIR version. */
  async saveMerged(path: string, text: string): Promise<void> {
    this.#apply(path, { type: 'merged', text });
    await this.save(path);
  }

  /** Leaves the editor and forgets the draft. The caller asks first when `hasUnsaved`. */
  drop(path: string): void {
    const held = this.#drafts.delete(path);
    if (held) {
      // The device's copy goes with it, and a write waiting for its turn never happens. A path with NO draft here is left alone:
      // closing the tab of a file whose kept draft has only been offered (not chosen yet) must not delete it.
      void this.#keepNow(path);
      this.#generations.set(path, (this.#generations.get(path) ?? 0) + 1);
      this.#publish();
    }
  }

  // ---- the device's copy ----

  /** Typing: the copy is written once it stops. */
  #keepSoon(path: string): void {
    if (this.#door() === undefined) return;
    clearTimeout(this.#timers.get(path));
    this.#timers.set(
      path,
      setTimeout(() => void this.#keepNow(path), this.#keepAfterMs),
    );
    this.#whenHidden();
  }

  /** The page goes to the background (or away): every copy waiting for typing to stop is written now. */
  #whenHidden(): void {
    if (this.#hiding !== null || typeof window === 'undefined') return;
    const hide = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') return;
      for (const path of [...this.#timers.keys()]) void this.#keepNow(path);
    };
    const away = (): void => {
      for (const path of [...this.#timers.keys()]) void this.#keepNow(path);
    };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', away);
    this.#hiding = () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', away);
    };
  }

  #settleTimer(path: string): void {
    const timer = this.#timers.get(path);
    if (timer !== undefined) clearTimeout(timer);
    this.#timers.delete(path);
    if (this.#timers.size === 0 && this.#hiding !== null) {
      this.#hiding();
      this.#hiding = null;
    }
  }

  /**
   * Makes the device's copy say what the draft says NOW: written while the text differs from the file, deleted when it does not
   * (or when there is no draft). It reads the state and calls the door in the same turn, so a call made later in the door's order
   * (a delete after a write still on its way) always wins: nothing in flight brings a deleted draft back.
   */
  async #keepNow(path: string): Promise<void> {
    this.#settleTimer(path);
    const held = this.#door();
    if (held === undefined) return;
    const { door, scope } = held;
    const state = this.#drafts.get(path)?.state;
    try {
      if (state === undefined || state.text === state.base) {
        await door.delete(scope.ferretId, path);
        this.#markKept(path, true);
        return;
      }
      const kept = await door.keep(scope.ferretId, path, {
        baseVersion: state.version,
        baseText: state.base,
        text: state.text,
        at: this.#now(),
      });
      this.#markKept(path, kept);
    } catch {
      // The door never throws; this is for a door that does. Typing is never slowed or stopped by the device's copy.
      this.#markKept(path, false);
    }
  }

  /** `kept`: the device holds what the draft says (or nothing is to be held). Otherwise the path is told to the person once. */
  #markKept(path: string, kept: boolean): void {
    if (kept) {
      if (this.#unkept.delete(path)) this.#publish();
    } else if (this.#drafts.has(path) && !this.#unkept.has(path)) {
      this.#unkept.add(path);
      this.#publish();
    }
  }

  // ---- what the device kept, coming back ----

  /**
   * Looks for drafts this device kept for this ferret and, for each, reads the file from the machine FIRST. A draft is offered
   * only once the machine has answered; one the device may no longer read is deleted and named in one line; offline or locked
   * leaves it kept and unsaid (the next call asks again). Never throws.
   */
  recover(): Promise<void> {
    const held = this.#door();
    if (held === undefined) return Promise.resolve();
    this.#recovering ??= (async () => {
      const paths = await held.door.paths(held.scope.ferretId).catch(() => [] as readonly string[]);
      await Promise.all(
        paths
          .filter(path => !this.#drafts.has(path) && !this.#offers.has(path))
          .map(path => this.#recoverOne(held, path)),
      );
    })().finally(() => {
      this.#recovering = null;
    });
    return this.#recovering;
  }

  async #recoverOne(
    { door, scope }: { readonly door: DraftDoor; readonly scope: FilesScope },
    path: string,
  ): Promise<void> {
    const stored = await door.read(scope.ferretId, path);
    if (stored === undefined) return;
    const verdict = await restoreVerdict(scope, path, stored);
    // Whatever happened while the machine was answering wins: a draft started or an offer settled meanwhile is not replaced.
    if (this.#drafts.has(path) || this.#offers.has(path)) return;
    switch (verdict.kind) {
      case 'wait':
        return;
      case 'already-saved':
        await door.delete(scope.ferretId, path);
        return;
      case 'removed':
        await door.delete(scope.ferretId, path);
        this.#removed = [...this.#removed, removedWords(path, verdict.why)];
        this.#publish();
        return;
      case 'offer':
        this.#offers.set(path, { path, at: stored.at, state: resumeEdit(path, stored, verdict.answer) });
        this.#publish();
        return;
    }
  }

  offer(path: string): DraftOffer | undefined {
    return this.#offers.get(path);
  }

  /** Continue editing: the offered draft becomes this ferret's draft of the file (still unsaved, still kept on the device). */
  continueEditing(path: string): void {
    const offer = this.#offers.get(path);
    const scope = this.#scope;
    if (offer === undefined || scope === undefined || this.#drafts.has(path)) return;
    this.#offers.delete(path);
    this.#drafts.set(path, { scope, state: offer.state });
    this.#publish();
  }

  /** Discard the offered draft: its text is deleted from the device. The caller asks first. */
  discardOffer(path: string): void {
    if (!this.#offers.delete(path)) return;
    const held = this.#door();
    if (held !== undefined) void held.door.delete(held.scope.ferretId, path);
    this.#publish();
  }

  /** The person has read the lines about removed drafts. */
  clearRemoved(): void {
    if (this.#removed.length === 0) return;
    this.#removed = [];
    this.#publish();
  }
}

const byClient = new WeakMap<FilesScope['client'], Map<string, DraftRegistry>>();
const byDaemon = new Map<string, DraftRegistry>();

/**
 * The registry of one ferret on one daemon, in page memory. Keyed by the DAEMON the client talks to when the shell says which (a
 * device paired again gets a new client for the same daemon and must find its drafts), else by the client itself (a test's).
 */
export const draftsFor = (scope: FilesScope): DraftRegistry => {
  const daemon = daemonOfClient(scope.client);
  if (daemon !== undefined) {
    const key = `${daemon}\n${scope.ferretId}`;
    const held = byDaemon.get(key) ?? new DraftRegistry();
    byDaemon.set(key, held);
    held.adopt(scope);
    return held;
  }
  const own = byClient.get(scope.client) ?? new Map<string, DraftRegistry>();
  byClient.set(scope.client, own);
  const made = own.get(scope.ferretId) ?? new DraftRegistry();
  own.set(scope.ferretId, made);
  made.adopt(scope);
  return made;
};
