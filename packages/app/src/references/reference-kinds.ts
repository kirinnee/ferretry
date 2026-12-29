/**
 * THE ONE TABLE OF WHAT A REFERENCE LOOKS LIKE (docs/reference-standard.md §4): each kind, the icon before it and its word. Whoever draws a
 * reference, or offers one, reads it here, so one thing never has two icons. The icon is the one the app shows for that thing elsewhere, by its
 * name in the one icon set (`shell/icons.tsx`).
 */
import type { ResolvedReference, SurfaceKind } from './grammar.ts';

/** A kind as a person tells them apart: a surface is its terminal, its page, its phone or its sent file. */
export type ReferenceKindName = Exclude<ResolvedReference['kind'], 'surface'> | SurfaceKind;

export interface ReferenceKindRow {
  /** Its name in `ICONS`. */
  readonly icon: string;
  /** What a screen reader says before the name where the written sign is not drawn: "terminal dev". */
  readonly word: string;
  /** Drawn as a solid shape: outlined at the height of a letter, a paw reads as a flower. */
  readonly solid?: true;
}

export const REFERENCE_KINDS: { readonly [Kind in ReferenceKindName]: ReferenceKindRow } = {
  agent: { icon: 'paw-print', word: 'ferret', solid: true },
  file: { icon: 'file-text', word: 'file' },
  task: { icon: 'square-check', word: 'task' },
  attention: { icon: 'inbox', word: 'agenda item' },
  topic: { icon: 'layers', word: 'topic' },
  loop: { icon: 'repeat', word: 'loop' },
  project: { icon: 'folder', word: 'project' },
  skill: { icon: 'wand-sparkles', word: 'skill' },
  pull: { icon: 'git-pull-request', word: 'pull request' },
  terminal: { icon: 'terminal', word: 'terminal' },
  browser: { icon: 'globe', word: 'browser page' },
  phone: { icon: 'smartphone', word: 'phone' },
  attachment: { icon: 'paperclip', word: 'file' },
};

export const referenceKindName = (reference: ResolvedReference): ReferenceKindName =>
  reference.kind === 'surface' ? reference.surface : reference.kind;

/** The part of a written token that only says its kind, or whose repository it is: the icon says the first, the link's title the second. */
const UNSAID = /^%(?:(?:terminal|browser|phone):|(?:pull|merge):[^/]+\/)/iu;

/** More than this beside the icon in one piece would be wider than a phone's line. */
const HEAD_CHARS = 24;

export interface ReferenceFace {
  /** Written, not drawn: it stays in the page's text, so what is copied and what is searched is the token. */
  readonly unsaid: string;
  /** What stays on one line with the icon. */
  readonly head: string;
  /** The rest of a long name, which may go on to the next line. */
  readonly tail: string;
}

/** How a token is drawn. In a text that is approved (`asWritten`) every letter of it is in sight. */
export function referenceFace(text: string, asWritten: boolean): ReferenceFace {
  const unsaid = asWritten ? '' : (UNSAID.exec(text)?.[0] ?? '');
  const shown = [...text.slice(unsaid.length)];
  // Past the first letter: the slash of `/summary` is its sign, not a folder.
  const slash = shown.indexOf('/', 1);
  const cut = Math.min(slash === -1 ? shown.length : slash + 1, HEAD_CHARS);
  return { unsaid, head: shown.slice(0, cut).join(''), tail: shown.slice(cut).join('') };
}
