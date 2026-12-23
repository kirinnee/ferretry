/**
 * EDITING ONE FILE: the state machine, and nothing that draws or reaches a daemon.
 *
 * A person presses Edit on a file the daemon sent a `version` for, types, and presses Save. The daemon writes only when the
 * file still has that version; otherwise it answers `409 changed` with the file as it is now, and NOTHING is written. This
 * module is the one place that says what each answer does to the person's text, and the rule it keeps is the owner's:
 * **text a person typed is never dropped by any event here except one they chose** (`use-theirs`, a discard). Every failure
 * (conflict, a deleted file, a refusal, a lost connection) keeps `text` exactly as it was and says why in `phase`.
 *
 *   clean ─type→ dirty ─save→ saving ─ok→ saved ─type→ dirty
 *                  │            ├─ changed ─→ conflict ─use-mine→ dirty (against THEIR version) ─save→ …
 *                  │            │                      ├─use-theirs→ clean (their text)
 *                  │            │                      └─merged→ dirty (the merged text, against their version)
 *                  │            ├─ gone ────→ gone (text kept; copy it)
 *                  │            ├─ refused ─→ refused (text kept; try again)
 *                  │            └─ offline ─→ offline (text kept; try again: the version check makes a repeat safe)
 *
 * A change on disk reaches an open draft while it is clean, dirty or saved (never during a save, a conflict, a merge by hand or
 * after a lost answer, where what is on disk is not known): `followed` makes it the new base (and, where the person had typed, merges
 * it into their text first: `file-follow-merge.ts`), `overlapped` is a change on the same lines, which touches nothing until the
 * person presses to choose (`see-overlap`, then the conflict choices above). None of them saves.
 */
import type { FsFile } from './wire.ts';

type EditPhase = 'clean' | 'dirty' | 'saving' | 'saved' | 'conflict' | 'gone' | 'refused' | 'offline';

/** The file as the daemon has it now, shown in a conflict. */
interface Theirs {
  readonly content: string;
  readonly version: string;
}

export interface EditState {
  readonly path: string;
  /** The text the file had when `version` was read (or last saved): what this draft was made from. */
  readonly base: string;
  /** The version a save sends back. */
  readonly version: string;
  /** What the person has now. */
  readonly text: string;
  readonly phase: EditPhase;
  /** While saving: the text that was sent, so a save that lands knows what is now on disk. */
  readonly sent?: string;
  /** In a conflict: the file as it is now. `null`: the daemon could not hand it over, so it is being read again. */
  readonly theirs?: Theirs | null;
  /** A sentence for `refused` and `offline`. */
  readonly note?: string;
  /** A change on disk on the same lines as the person's text: nothing was changed; `see-overlap` opens the conflict choices for it. */
  readonly incoming?: Theirs;
  /** What the last change from disk did to this draft ('merged' into typed text, or 'updated' the text of an untouched draft), and when. */
  readonly followed?: { readonly kind: 'merged' | 'updated'; readonly at: number };
  /** While merging by hand: the person's own text as it was when they started, so Back can return it (kept here, not in a component, so a remount keeps it). */
  readonly beforeMerge?: string;
}

export type EditEvent =
  | { readonly type: 'type'; readonly text: string }
  | { readonly type: 'save-start' }
  | { readonly type: 'saved'; readonly version: string }
  | { readonly type: 'changed'; readonly current: Theirs | null }
  | { readonly type: 'theirs-read'; readonly current: Theirs }
  | { readonly type: 'gone' }
  | { readonly type: 'refused'; readonly note: string }
  | { readonly type: 'offline'; readonly note: string }
  | { readonly type: 'merge-start' }
  | { readonly type: 'merge-back' }
  | { readonly type: 'use-mine' }
  | { readonly type: 'use-theirs' }
  | { readonly type: 'merged'; readonly text: string }
  | {
      readonly type: 'followed';
      readonly theirs: Theirs;
      readonly text: string;
      readonly at: number;
      /** Decided BEFORE the change was put into the editor (which already counts as typing): was there typed text to merge it into? */
      readonly kind: 'merged' | 'updated';
    }
  | { readonly type: 'overlapped'; readonly theirs: Theirs }
  | { readonly type: 'overlap-gone' }
  | { readonly type: 'see-overlap' };

/** Starts a draft on a file read just now: nothing typed yet. */
export const startEdit = (path: string, content: string, version: string): EditState => ({
  path,
  base: content,
  version,
  text: content,
  phase: 'clean',
});

/**
 * Whether anything would be lost by leaving: text that is not on disk, or a text whose disk state is not known to match
 * `base`. While a save is on its way, in a conflict, after a lost connection (the save may have landed) and when the file is
 * gone, typing back to `base` does NOT make the draft clean: the disk may hold the sent text or somebody else's. Total on every phase.
 */
export const hasUnsaved = (state: EditState): boolean =>
  state.text !== state.base ||
  state.phase === 'gone' ||
  state.phase === 'saving' ||
  state.phase === 'conflict' ||
  // "refused" can follow a save that landed (a lost reply, then a refusal): the disk may hold the sent text.
  state.phase === 'offline' ||
  state.phase === 'refused';

/** Whether a change on disk may be taken into this draft now: only where what is on disk is known to be `base`. */
export const canFollow = (state: EditState): boolean =>
  state.phase === 'clean' || state.phase === 'dirty' || state.phase === 'saved';

/** Whether a save can be started now: something to save, and no save already on its way. */
export const canSave = (state: EditState): boolean =>
  state.phase !== 'saving' &&
  state.phase !== 'gone' &&
  // A conflict is settled by a choice, not by pressing Save over it.
  state.phase !== 'conflict' &&
  // After a lost connection the file may already hold the sent text, so Save stays allowed even when the text is back to base:
  // the repeat is safe (the daemon answers a text it already holds with 200), and it is the only way to learn what is on disk.
  (state.text !== state.base || state.phase === 'offline' || state.phase === 'refused');

const afterTyping = (state: EditState, text: string): EditState => {
  switch (state.phase) {
    case 'saving':
      return { ...state, text };
    case 'conflict':
    case 'gone':
      return { ...state, text };
    case 'saved':
      return text === state.base ? { ...state, text } : { ...state, text, phase: 'dirty' };
    // The save may have landed: typing never makes this clean, only a save that is answered does.
    case 'offline':
    case 'refused':
      return { ...state, text };
    default: {
      // Typed back to what the file was: there is nothing of the person's left to meet a change on disk.
      const { note: _note, incoming: _incoming, ...rest } = state;
      return text === state.base
        ? { ...rest, text, phase: 'clean' }
        : { ...rest, ...(state.incoming === undefined ? {} : { incoming: state.incoming }), text, phase: 'dirty' };
    }
  }
};

/** The one transition function. Pure and total: an event that does not apply to the phase leaves the state as it was. */
export const reduceEdit = (state: EditState, event: EditEvent): EditState => {
  switch (event.type) {
    case 'type':
      return event.text === state.text ? state : afterTyping(state, event.text);
    case 'save-start': {
      if (!canSave(state)) return state;
      // A change on the same lines that was waiting for a choice goes: a save that lands settles it, and a real clash comes back as
      // the save's own `409 changed` (with the file as it is THEN), not as a button that offers a text the disk no longer holds.
      const { note: _note, followed: _followed, incoming: _incoming, ...rest } = state;
      return { ...rest, phase: 'saving', sent: state.text };
    }
    case 'saved': {
      if (state.phase !== 'saving') return state;
      const { sent, note: _note, theirs: _theirs, ...rest } = state;
      const written = sent ?? state.text;
      // Typing while the save was on its way is not lost: it is what the file now differs from.
      return { ...rest, base: written, version: event.version, phase: state.text === written ? 'saved' : 'dirty' };
    }
    case 'changed': {
      if (state.phase !== 'saving') return state;
      const { sent: _sent, note: _note, incoming: _incoming, ...rest } = state;
      return { ...rest, phase: 'conflict', theirs: event.current };
    }
    case 'theirs-read':
      return state.phase === 'conflict' && state.theirs === null ? { ...state, theirs: event.current } : state;
    case 'gone': {
      if (state.phase !== 'saving') return state;
      const { sent: _sent, note: _note, theirs: _theirs, ...rest } = state;
      return { ...rest, phase: 'gone' };
    }
    case 'refused':
    case 'offline': {
      if (state.phase !== 'saving' && !(event.type === 'refused' && state.phase === 'conflict')) return state;
      const { sent: _sent, theirs: _theirs, ...rest } = state;
      return { ...rest, phase: event.type, note: event.note };
    }
    case 'merge-start':
      return state.phase === 'conflict' && state.beforeMerge === undefined
        ? { ...state, beforeMerge: state.text }
        : state;
    case 'merge-back': {
      if (state.phase !== 'conflict' || state.beforeMerge === undefined) return state;
      const { beforeMerge, ...rest } = state;
      return { ...rest, text: beforeMerge };
    }
    case 'use-mine': {
      // Mine goes against THEIR version, so another change made in between conflicts again instead of being overwritten.
      if (state.phase !== 'conflict' || !state.theirs) return state;
      const { theirs, note: _note, beforeMerge: _merge, incoming: _incoming, ...rest } = state;
      return {
        ...rest,
        base: theirs.content,
        version: theirs.version,
        phase: state.text === theirs.content ? 'clean' : 'dirty',
      };
    }
    case 'use-theirs': {
      if (state.phase !== 'conflict' || !state.theirs) return state;
      const { theirs, note: _note, beforeMerge: _merge, incoming: _incoming, ...rest } = state;
      return { ...rest, base: theirs.content, version: theirs.version, text: theirs.content, phase: 'clean' };
    }
    case 'merged': {
      if (state.phase !== 'conflict' || !state.theirs) return state;
      const { theirs, note: _note, beforeMerge: _merge, incoming: _incoming, ...rest } = state;
      return {
        ...rest,
        base: theirs.content,
        version: theirs.version,
        text: event.text,
        phase: event.text === theirs.content ? 'clean' : 'dirty',
      };
    }
    case 'followed': {
      if (!canFollow(state)) return state;
      const { incoming: _incoming, note: _note, ...rest } = state;
      return {
        ...rest,
        base: event.theirs.content,
        version: event.theirs.version,
        text: event.text,
        phase: event.text === event.theirs.content ? 'clean' : 'dirty',
        // An untouched draft is "updated"; typed text had the change "merged" into it.
        followed: { kind: event.kind, at: event.at },
      };
    }
    case 'overlapped': {
      // Only text that is not on disk can meet a change on disk: a draft with nothing typed just takes it (`followed`).
      if (state.phase !== 'dirty' || state.incoming?.version === event.theirs.version) return state;
      return { ...state, incoming: event.theirs };
    }
    case 'overlap-gone': {
      if (state.incoming === undefined) return state;
      const { incoming: _incoming, ...rest } = state;
      return rest;
    }
    case 'see-overlap': {
      if (state.phase !== 'dirty' || state.incoming === undefined) return state;
      const { incoming, ...rest } = state;
      return { ...rest, phase: 'conflict', theirs: incoming };
    }
  }
};

/**
 * The line endings of a text: `lf` (also a text with no line break), `crlf` (every break is CRLF), or `mixed` (anything else,
 * a lone CR included). The editor keeps CRLF exactly (CodeMirror joins its lines with the separator it is told), and a text
 * it could not give back byte for byte is not offered for editing at all.
 */
export const lineEndings = (text: string): 'lf' | 'crlf' | 'mixed' => {
  const crlf = (text.match(/\r\n/gu) ?? []).length;
  const lf = (text.match(/\n/gu) ?? []).length;
  const cr = (text.match(/\r/gu) ?? []).length;
  if (cr !== crlf) return 'mixed';
  if (crlf === 0) return 'lf';
  return crlf === lf ? 'crlf' : 'mixed';
};

/** The separator a text uses when it is not LF: CRLF only when every break is CRLF (a mixed text is never offered for editing). */
export const separatorOf = (text: string): string | undefined => (lineEndings(text) === 'crlf' ? '\r\n' : undefined);

/** Why a shown text file has no Edit button, in the words the button's tooltip uses. */
const READ_ONLY_WORDS: Readonly<Record<string, string>> = {
  masked: 'This file holds a private value, so it is shown masked and cannot be edited here.',
  'not-text': 'This file is not plain text the editor can save back exactly.',
  ignored: 'This file is ignored by git, so it is shown here to read and cannot be edited.',
  'too-large': 'This file is too large to edit here (over 1 MB).',
  mixed:
    'This file mixes line endings (or holds a lone carriage return), so an editor could not give it back exactly as it is.',
  linked: 'This file has more than one name (a hard link), so a save could change another file too.',
};

/** Why a device that may read the files but not change them sees no working Edit (the grant's own word: Gate's `filesystem` `configure`). */
export const GRANT_WORDS: Readonly<Record<'not-granted' | 'device-not-granted', string>> = {
  'not-granted': 'The operator of this machine has switched off changing files from paired devices.',
  'device-not-granted':
    "This device may read this machine's files but has not been given the right to change them. Give it that with `fy device grant <device> filesystem --configure` at the machine.",
};

/** What the file bar offers for this file: an Edit button with the version a save must send, or the reason there is none. */
export type EditOffer =
  | { readonly kind: 'edit'; readonly version: string; readonly content: string }
  | { readonly kind: 'read-only'; readonly why: string }
  | { readonly kind: 'none' };

export const editOffer = (file: FsFile | null): EditOffer => {
  if (file === null) return { kind: 'none' };
  // An ignored file that is shown is only read: its version is for following a ferret's change, never for a save.
  if (file.ignored === true)
    return file.content === undefined ? { kind: 'none' } : { kind: 'read-only', why: READ_ONLY_WORDS.ignored ?? '' };
  if (file.version !== undefined && file.content !== undefined && file.redacted !== true) {
    if (lineEndings(file.content) === 'mixed') return { kind: 'read-only', why: READ_ONLY_WORDS.mixed ?? '' };
    return { kind: 'edit', version: file.version, content: file.content };
  }
  if (file.redacted === true) return { kind: 'read-only', why: READ_ONLY_WORDS.masked ?? '' };
  if (file.readOnly !== undefined) return { kind: 'read-only', why: READ_ONLY_WORDS[file.readOnly] ?? '' };
  // A refused, ignored, binary or denied file already says why in its own notice; a revision view has no version either.
  return { kind: 'none' };
};

/** The line the person sees for a draft's state, or `null` when there is nothing to say. */
export const phaseWords = (state: EditState): string | null => {
  switch (state.phase) {
    case 'saving':
      return 'Saving…';
    case 'saved':
      return 'Saved';
    case 'dirty':
      return 'Unsaved changes';
    case 'conflict':
      return 'This file changed while you were editing. Nothing was overwritten.';
    case 'gone':
      return 'This file was deleted while you were editing. Your text is still here.';
    case 'refused':
    case 'offline':
      return state.note ?? null;
    case 'clean':
      return null;
  }
};

/** The clock time a line says, in the device's own way of writing it. */
const clockWords = (at: number): string => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** The one line the reading view (and an untouched draft) says after the file changed on disk under it. */
export const updatedWords = (at: number): string => `Updated by a change on disk, ${clockWords(at)}`;

/** The one line a draft says after a change on disk was merged into the person's text. */
export const MERGED_WORDS = 'A change on disk was merged into your text.';

/** The line a draft says while a change on disk sits on the same lines as the person's text: nothing was merged. */
export const OVERLAP_WORDS = 'This file changed on the same lines. Nothing was merged into your text.';

/** The line for what the last change from disk did to a draft, or `null` when nothing did. */
export const followedWords = (state: EditState): string | null =>
  state.followed === undefined
    ? null
    : state.followed.kind === 'merged'
      ? MERGED_WORDS
      : updatedWords(state.followed.at);

/** The words of the question that guards leaving with unsaved text, for one file or several. */
export const unsavedQuestion = (paths: readonly string[]): { readonly title: string; readonly message: string } => {
  const names = paths.slice(0, 5).join(', ') + (paths.length > 5 ? ` and ${String(paths.length - 5)} more` : '');
  return paths.length === 1
    ? {
        title: 'Discard your changes?',
        message: `${names} has changes that are not saved. If you leave now they are lost.`,
      }
    : {
        title: 'Discard your changes?',
        message: `${String(paths.length)} files have changes that are not saved: ${names}. If you leave now they are lost.`,
      };
};

/** What the machine says of a file a stored draft was made from: the file now, or that it is gone. */
export type RestoreAnswer =
  | { readonly kind: 'file'; readonly content: string; readonly version: string }
  | { readonly kind: 'gone' }
  /** The file can be read but no longer edited here (mixed line endings, too large, a hard link, not text): the text is kept, as a refusal. */
  | { readonly kind: 'uneditable'; readonly note: string };

/** The draft a device kept (`file-drafts.ts`): the version and text it was made from, and what was typed. */
export interface StoredDraft {
  readonly baseVersion: string;
  readonly baseText: string;
  readonly text: string;
}

/**
 * The state a stored draft comes back as, once the machine has said what the file is now. The same version: the editor
 * opens with the typed text, unsaved. Another version: the conflict view, with the file as it is now. Gone: the typed text and
 * the deleted-file words. Pure: nothing is decided from the stored row alone.
 */
export const resumeEdit = (path: string, stored: StoredDraft, answer: RestoreAnswer): EditState => {
  const made = { path, base: stored.baseText, version: stored.baseVersion, text: stored.text } as const;
  if (answer.kind === 'gone') return { ...made, phase: 'gone' };
  if (answer.kind === 'uneditable') return { ...made, phase: 'refused', note: answer.note };
  if (answer.version === stored.baseVersion)
    return { ...made, base: answer.content, phase: stored.text === answer.content ? 'clean' : 'dirty' };
  return { ...made, phase: 'conflict', theirs: { content: answer.content, version: answer.version } };
};
