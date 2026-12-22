/**
 * THE DRAFTS OF ONE FERRET'S FILES: what a person has typed and not yet saved, kept for as long as the workspace lives.
 *
 * A draft must outlive the pane that shows it: the Files pane unmounts when a phone closes its sheet or another tab takes
 * the screen, and a save in flight must still land and still be heard. It must also outlive the WORKSPACE: picking another
 * ferret in the drawer or pressing Back replaces the workspace without asking anybody (only some links ask), so a draft held by the
 * workspace would go with it. So the registry is a plain store in PAGE MEMORY, per daemon client and ferret (`draftsFor`),
 * never written to IndexedDB or localStorage (file text is not put on this device's disk), and the save runs here, not in a
 * component. Coming back to the ferret finds the draft; the page warns before a reload or a closed tab while any is unsaved.
 *
 * It decides nothing about WHAT a state means (`file-edit-model.ts`) and draws nothing. It does three things: holds the
 * state per path, runs a save and feeds its answer back, and warns the browser while anything is unsaved.
 */
import { fsApi } from './files-api.ts';
import { type EditEvent, type EditState, hasUnsaved, lineEndings, reduceEdit, startEdit } from './file-edit-model.ts';
import { daemonOfClient } from '@ferretry/app';
import type { FilesScope } from './scope.ts';

interface Draft {
  scope: FilesScope;
  state: EditState;
}

export interface DraftSnapshot {
  readonly drafts: ReadonlyMap<string, EditState>;
  /**
   * How many times each path's disk state changed under a draft (a save landed, the draft ended). A reading view keyed on it
   * reads the file again, so it never shows the text from before a save.
   */
  readonly generations: ReadonlyMap<string, number>;
}

const EMPTY: DraftSnapshot = { drafts: new Map(), generations: new Map() };

export class DraftRegistry {
  /** `deadlineMs`: how long a save waits for its answer (tests shorten it). */
  constructor(private readonly deadlineMs?: number) {}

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
    for (const draft of this.#drafts.values()) draft.scope = scope;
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
    // Typing inside one phase changes only the text, which the editor itself holds: nobody redraws for it.
    if (event.type === 'type' && before.phase === next.phase) return;
    this.#publish();
  }

  /** Starts a draft on a file read just now. A draft already there (a pane that remounted) is kept, never replaced. */
  begin(scope: FilesScope, path: string, content: string, version: string): EditState {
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
    const outcome = await fsApi.save(draft.scope, path, started.sent, started.version, this.deadlineMs);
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
    if (this.#drafts.delete(path)) {
      this.#generations.set(path, (this.#generations.get(path) ?? 0) + 1);
      this.#publish();
    }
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
  const held = own.get(scope.ferretId);
  if (held !== undefined) return held;
  const made = new DraftRegistry();
  own.set(scope.ferretId, made);
  return made;
};
