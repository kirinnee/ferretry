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
  canFollow,
  type EditEvent,
  type EditState,
  hasUnsaved,
  lineEndings,
  reduceEdit,
  resumeEdit,
  startEdit,
} from './file-edit-model.ts';
import { daemonOfClient, type DraftDoor, draftDoorOfClient } from '@ferretry/app';
import { RESTORE_DEADLINE_MS, removedWords, restoreVerdict } from './file-draft-restore.ts';
import type { LineRange, Splice } from './file-follow-merge.ts';
import type { FilesScope } from './scope.ts';

interface Draft {
  scope: FilesScope;
  state: EditState;
}

/** A change from disk, made ready for an editor holding the person's text: the splices to dispatch and the lines to mark. */
export interface EditorChange {
  readonly splices: readonly Splice[];
  readonly lines: readonly LineRange[];
  /** The text the splices were worked out for (the draft's text, as the file's own bytes decode): an editor holding anything else refuses. */
  readonly mine: string;
  /** The whole text it makes, as the file's own bytes decode, for an editor that cannot take splices (the plain text box). */
  readonly text: string;
}

/** The text area on screen for one draft, as the registry sees it: it is asked, never told. */
export interface EditorBridge {
  /** An IME composition is open (or anything else that means the text must not be touched now): the change waits. */
  readonly busy: () => boolean;
  /** Puts the change into the editor as one step the undo history does not hold; `false`: nothing was done. */
  readonly apply: (change: EditorChange) => boolean;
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
  'followed',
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
  /** How long the machine has to answer a restore's read of the file (no answer = wait). */
  readonly restoreDeadlineMs?: number;
  /** Loads the merge code (a separate chunk, fetched the first time a change meets typed text). A test hands a slow one. */
  readonly loadMerge?: () => Promise<typeof import('./file-follow-merge.ts')>;
}

export class DraftRegistry {
  readonly #deadlineMs: number | undefined;
  readonly #now: () => number;
  readonly #keepAfterMs: number;
  readonly #restoreDeadlineMs: number;
  readonly #loadMerge: () => Promise<typeof import('./file-follow-merge.ts')>;
  /**
   * The "has it changed?" question out for each path: one at a time per draft. It stops counting as out when the draft is another one
   * (Discard, then Edit again), the pairing is another (a new client), or it was stopped (the page was hidden): an old question that
   * never ends must not keep a new one from being asked.
   */
  readonly #asking = new Map<
    string,
    { readonly draft: Draft; readonly epoch: number; readonly signal: AbortSignal | undefined }
  >();

  constructor(options: DraftRegistryOptions | number = {}) {
    const given = typeof options === 'number' ? { deadlineMs: options } : options;
    this.#deadlineMs = given.deadlineMs;
    this.#now = given.now ?? Date.now;
    this.#keepAfterMs = given.keepAfterMs ?? KEEP_AFTER_MS;
    this.#restoreDeadlineMs = given.restoreDeadlineMs ?? RESTORE_DEADLINE_MS;
    this.#loadMerge = given.loadMerge ?? (() => import('./file-follow-merge.ts'));
  }

  #scope: FilesScope | undefined;
  #offers = new Map<string, DraftOffer>();
  #removed: string[] = [];
  #unkept = new Set<string>();
  #timers = new Map<string, ReturnType<typeof setTimeout>>();
  #hiding: (() => void) | null = null;
  #recovering: Promise<void> | null = null;
  /** Paths the device listed that the machine has not yet answered for: Edit asks again before it begins, and no write touches their row. */
  #unsettled = new Set<string>();
  /** Paths whose row THIS registry wrote or resumed: only those it may delete (another tab's, or a not yet offered one, is not its to). */
  #wrote = new Set<string>();
  /** Moves when the client changes: an answer still on its way from the old pairing is ignored. */
  #epoch = 0;
  /** Moves for a path whenever the person settles its draft (Discard, Continue, the end of an edit): a restore answer begun before is ignored. */
  #marks = new Map<string, number>();

  #moved(path: string): void {
    this.#marks.set(path, (this.#marks.get(path) ?? 0) + 1);
  }

  #drafts = new Map<string, Draft>();
  #editors = new Map<string, EditorBridge>();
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
    const changed = this.#scope !== undefined && this.#scope.client !== scope.client;
    this.#scope = scope;
    for (const draft of this.#drafts.values()) draft.scope = scope;
    if (!changed) return;
    // A new pairing (or a new connection): what was offered or judged under the old one is not drawn again, an answer still on its way
    // from the old client is ignored, and what is still unsaved on screen is written again, because the rows the wipe took are gone.
    this.#epoch += 1;
    this.#offers.clear();
    this.#removed = [];
    this.#unsettled.clear();
    this.#wrote.clear();
    this.#unkept.clear();
    this.#recovering = null;
    for (const [path, draft] of this.#drafts) if (hasUnsaved(draft.state)) this.#keepSoon(path);
    this.#publish();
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
    // The registry's own client wins: a press that began under an older pairing must not put it back on a dead client.
    this.#scope ??= scope;
    const existing = this.#drafts.get(path);
    if (existing !== undefined) return existing.state;
    const state = startEdit(path, content, version);
    this.#drafts.set(path, { scope: this.#scope, state });
    this.#publish();
    return state;
  }

  /**
   * The text area on screen for this path says so, so a change from disk can be put into it. Answers how to say it is gone (a
   * newer one that took its place is left alone).
   */
  attachEditor(path: string, bridge: EditorBridge): () => void {
    this.#editors.set(path, bridge);
    return () => {
      if (this.#editors.get(path) === bridge) this.#editors.delete(path);
    };
  }

  /**
   * ONE QUESTION TO THE MACHINE ABOUT AN OPEN DRAFT'S FILE ("has it changed?"), and what follows from the answer. It never
   * saves, and it changes nothing the person typed except by the three-way (`file-follow-merge.ts`):
   *  - nothing typed: the draft takes the new text and version;
   *  - typed text on different lines: the change is merged into the text (one step the undo history does not hold) and the
   *    draft's base and version become the disk's;
   *  - the same or touching lines, a file whose line endings changed, or a file that cannot be merged: nothing is touched;
   *    the draft says so and the person chooses (`see-overlap`).
   *
   * WHAT THE PERSON CAN DO WHILE IT WAITS (each await below). The question itself may take seconds, and the merge code may be
   * a download. So: while it waits they may type (the merge is worked out from the text as it is AFTER the answer), save (the
   * draft is "saving", then its version moves), choose in a conflict, merge by hand, discard, or switch the pane (the editor on
   * screen is looked up AFTER the last await). An answer is therefore used only if the draft is still the same one, still
   * stands on the version the question was asked for, and may still follow; otherwise it is dropped, and the next question
   * says it again. After the last await nothing awaits until the editor has taken the change: no turn of the loop can come
   * between reading the draft and putting the change in.
   *
   * It does not ask at all while an IME composition is open (the answer could not be used, and a long composition would
   * bring the whole file every time), and not while a question of this draft is still out. A failure throws, and so does a file
   * that is no longer text this page can follow (masked now, gone, binary): the caller backs off, so it is not asked again at
   * once; the next save says why.
   */
  async follow(path: string, signal?: AbortSignal): Promise<void> {
    const draft = this.#drafts.get(path);
    if (draft === undefined || !canFollow(draft.state)) return;
    const out = this.#asking.get(path);
    if (out !== undefined && out.draft === draft && out.epoch === this.#epoch && out.signal?.aborted !== true) return;
    if (this.#editors.get(path)?.busy() === true) return;
    const asked = draft.state.version;
    const epoch = this.#epoch;
    // While a change on the same lines waits for a choice, the question is about THAT version: nothing new to say until it moves.
    const known = draft.state.phase === 'dirty' ? (draft.state.incoming?.version ?? asked) : asked;
    let answer: Awaited<ReturnType<typeof fsApi.follow>>;
    const mark = { draft, epoch, signal };
    this.#asking.set(path, mark);
    try {
      answer = await fsApi.follow(draft.scope, path, known, signal);
    } finally {
      if (this.#asking.get(path) === mark) this.#asking.delete(path);
    }
    // A new pairing (another client) or a stopped asking: the answer is for what is no longer there.
    if (signal?.aborted === true || epoch !== this.#epoch) return;
    if (this.#drafts.get(path) !== draft || draft.state.version !== asked) return;
    if ('unchanged' in answer) return;
    if (answer.version === undefined || answer.content === undefined || answer.redacted === true)
      throw new Error('the file is not text this page can follow now');
    await this.#take(path, draft, { asked, epoch }, { content: answer.content, version: answer.version });
  }

  async #take(
    path: string,
    draft: Draft,
    since: { readonly asked: string; readonly epoch: number },
    theirs: { readonly content: string; readonly version: string },
  ): Promise<void> {
    // The only await. The merge code is a download the first time; everything below runs in one turn.
    const { mergeDiskChange } = await this.#loadMerge();
    const state = draft.state;
    if (this.#drafts.get(path) !== draft || state.version !== since.asked || since.epoch !== this.#epoch) return;
    if (!canFollow(state)) return;
    if (theirs.version === state.version) {
      // The disk went back to what the draft was made from: a change on the same lines is gone with it.
      this.#apply(path, { type: 'overlap-gone' });
      return;
    }
    if (state.incoming?.version === theirs.version) return;
    // Read NOW, after the download: the editor that is on screen, and whether a composition is open in it.
    const bridge = this.#editors.get(path);
    if (bridge?.busy() === true) return;
    const merge = mergeDiskChange(state.base, state.text, theirs.content);
    if (merge.kind === 'overlap') {
      // Nothing typed and still no merge: the file's line endings changed. The editor cannot join its lines the new way, so it
      // goes, and the reading view shows the file as it is.
      if (state.text === state.base) this.drop(path);
      else this.#apply(path, { type: 'overlapped', theirs });
      return;
    }
    if (
      bridge !== undefined &&
      !bridge.apply({
        splices: merge.splices,
        lines: state.text === state.base ? [] : merge.lines,
        mine: state.text,
        text: merge.text,
      })
    )
      return;
    this.#apply(path, {
      type: 'followed',
      theirs,
      text: merge.text,
      at: this.#now(),
      kind: state.text === state.base ? 'updated' : 'merged',
    });
  }

  /** The person pressed to choose between their text and a change on the same lines: the conflict choices open. */
  seeOverlap(path: string): void {
    this.#apply(path, { type: 'see-overlap' });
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
    this.#moved(path);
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
      // "Not saved" is the model's word (`hasUnsaved`), not "differs from the file": text typed back to the file's own is still
      // unsaved while a save is on its way, after a lost connection and once the file is gone.
      if (state === undefined || !hasUnsaved(state)) {
        // Only a row this registry wrote or resumed is its to delete.
        if (this.#wrote.delete(path)) await door.delete(scope.ferretId, path);
        this.#markKept(path, true);
        return;
      }
      // A kept draft the machine has not yet answered for is never overwritten: the person is told this one lives only while the page is open.
      if (this.#unsettled.has(path)) {
        this.#markKept(path, false);
        return;
      }
      this.#wrote.add(path);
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
   * leaves it kept and unsaid (the next call asks again). A path already offered is asked about again: an offer the machine no
   * longer vouches for is taken away. Never throws.
   */
  recover(): Promise<void> {
    const held = this.#door();
    if (held === undefined) return Promise.resolve();
    this.#recovering ??= (async () => {
      const epoch = this.#epoch;
      const paths = await held.door.paths(held.scope.ferretId).catch(() => [] as readonly string[]);
      if (epoch !== this.#epoch) return;
      const todo = paths.filter(path => !this.#drafts.has(path));
      for (const path of todo) if (!this.#offers.has(path)) this.#unsettled.add(path);
      await Promise.all(todo.map(path => this.#recoverOne(held, path, epoch)));
    })().finally(() => {
      this.#recovering = null;
    });
    return this.#recovering;
  }

  async #recoverOne(
    { door, scope }: { readonly door: DraftDoor; readonly scope: FilesScope },
    path: string,
    epoch: number,
  ): Promise<void> {
    const mark = this.#marks.get(path) ?? 0;
    const stored = await door.read(scope.ferretId, path);
    if (epoch !== this.#epoch || mark !== (this.#marks.get(path) ?? 0)) return;
    if (stored === undefined) {
      this.#unsettled.delete(path);
      if (this.#offers.delete(path)) this.#publish();
      return;
    }
    const verdict = await restoreVerdict(scope, path, stored, this.#restoreDeadlineMs);
    // The pairing changed, the person settled this draft (Discard, Continue, the end of an edit) or one was started meanwhile: that
    // wins, and nothing is replaced or brought back by an answer that was already on its way.
    if (epoch !== this.#epoch || mark !== (this.#marks.get(path) ?? 0) || this.#drafts.has(path)) return;
    switch (verdict.kind) {
      case 'wait':
        // Not answered: nothing of the draft is shown, an offer made before included.
        this.#unsettled.add(path);
        if (this.#offers.delete(path)) this.#publish();
        return;
      case 'already-saved':
        this.#unsettled.delete(path);
        await door.delete(scope.ferretId, path);
        if (this.#offers.delete(path)) this.#publish();
        return;
      case 'removed':
        this.#unsettled.delete(path);
        this.#offers.delete(path);
        await door.delete(scope.ferretId, path);
        this.#removed = [...this.#removed.filter(line => line !== removedWords(path)), removedWords(path)];
        this.#publish();
        return;
      case 'offer':
        this.#unsettled.delete(path);
        this.#offers.set(path, { path, at: stored.at, state: resumeEdit(path, stored, verdict.answer) });
        this.#publish();
        return;
    }
  }

  /**
   * Before Edit begins a NEW draft of a file: whether a draft the device kept for it must come first. `offered`: continue it.
   * `unsure`: the device holds one and the machine has not answered about it, so no new draft is begun over it. `clear`: begin.
   */
  async prepareEdit(path: string): Promise<'offered' | 'unsure' | 'clear'> {
    if (this.#offers.has(path)) return 'offered';
    if (this.#drafts.has(path)) return 'clear';
    const held = this.#door();
    if (held === undefined) return 'clear';
    const epoch = this.#epoch;
    // Always asked, even before the device's list was read: with no row this is one local read.
    await this.#recoverOne(held, path, epoch);
    // The pairing changed while this waited: whatever was answered belongs to the old one.
    if (epoch !== this.#epoch) return 'unsure';
    if (this.#offers.has(path)) return 'offered';
    return this.#drafts.has(path) ? 'clear' : this.#unsettled.has(path) ? 'unsure' : 'clear';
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
    this.#unsettled.delete(path);
    this.#moved(path);
    // The row on the device is this draft's now: its Discard, its save and its end delete it.
    this.#wrote.add(path);
    this.#drafts.set(path, { scope, state: offer.state });
    this.#publish();
  }

  /** Discard the offered draft: its text is deleted from the device. The caller asks first. */
  discardOffer(path: string): void {
    if (!this.#offers.delete(path)) return;
    this.#moved(path);
    this.#wrote.delete(path);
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
export const draftsFor = (scope: FilesScope, options?: DraftRegistryOptions): DraftRegistry => {
  const daemon = daemonOfClient(scope.client);
  if (daemon !== undefined) {
    const key = `${daemon}\n${scope.ferretId}`;
    const held = byDaemon.get(key) ?? new DraftRegistry(options);
    byDaemon.set(key, held);
    held.adopt(scope);
    return held;
  }
  const own = byClient.get(scope.client) ?? new Map<string, DraftRegistry>();
  byClient.set(scope.client, own);
  const made = own.get(scope.ferretId) ?? new DraftRegistry(options);
  own.set(scope.ferretId, made);
  made.adopt(scope);
  return made;
};
