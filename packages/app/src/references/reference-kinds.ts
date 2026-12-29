/**
 * THE ONE TABLE OF WHAT A REFERENCE LOOKS LIKE (docs/reference-standard.md §4): each kind, the icon before it and its word. Whoever draws a
 * reference, or offers one, reads it here, so one thing never has two icons. The icon is the one the app shows for that thing elsewhere, by its
 * name in the one icon set (`shell/icons.tsx`).
 */
import type { ResolvedReference, SurfaceKind } from './grammar.ts';

/** A kind as a person tells them apart: a surface is its terminal, its page, its phone or its sent file. */
export type ReferenceKindName = Exclude<ResolvedReference['kind'], 'surface'> | SurfaceKind;

/** A rung of the `@` ladder: how many `@` open it (`@` files … `@@@@@@@` "Open here"). */
export type LadderStep = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface ReferenceKindRow {
  /** Its name in `ICONS`. */
  readonly icon: string;
  /** What a screen reader says before the name where the written sign is not drawn: "terminal dev". */
  readonly word: string;
  /**
   * That icon as one shape. A text may hold hundreds of references, and an icon drawn by its component costs five times as much as this;
   * `reference-link.test.tsx` holds each to what the icon set draws.
   */
  readonly shape: string;
  /** Drawn as a solid shape: outlined at the height of a letter, a paw reads as a flower. */
  readonly solid?: true;
  /**
   * THE LADDER COLUMN (docs/reference-standard.md §5): the rung of the `@` ladder this kind is on, and the word of the many that rung is
   * called by ("Topics, 5 times @"). Kinds on one rung share it (terminals, pages and phones are all "Open here"). A kind with no
   * `step` (a loop, a skill, a pull request, a sent file) is not on the ladder. Whatever draws or routes the ladder reads these two
   * and keeps no list of rungs of its own.
   */
  readonly step?: LadderStep;
  readonly many?: string;
}

export const REFERENCE_KINDS: { readonly [Kind in ReferenceKindName]: ReferenceKindRow } = {
  agent: {
    icon: 'paw-print',
    word: 'ferret',
    step: 2,
    many: 'Ferrets',
    solid: true,
    shape:
      'M9 4a2 2 0 1 0 4 0a2 2 0 1 0 -4 0ZM16 8a2 2 0 1 0 4 0a2 2 0 1 0 -4 0ZM18 16a2 2 0 1 0 4 0a2 2 0 1 0 -4 0ZM9 10a5 5 0 0 1 5 5v3.5a3.5 3.5 0 0 1-6.84 1.045Q6.52 17.48 4.46 16.84A3.5 3.5 0 0 1 5.5 10Z',
  },
  file: {
    icon: 'file-text',
    word: 'file',
    step: 1,
    many: 'Files',
    shape: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7ZM14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8',
  },
  task: {
    icon: 'square-check',
    word: 'task',
    step: 4,
    many: 'Tasks',
    shape: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2ZM9 12l2 2 4-4',
  },
  attention: {
    icon: 'inbox',
    word: 'agenda item',
    step: 3,
    many: 'Agenda',
    shape:
      'M22 12 16 12 14 15 10 15 8 12 2 12M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
  },
  topic: {
    icon: 'layers',
    word: 'topic',
    step: 5,
    many: 'Topics',
    shape:
      'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83zM2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17',
  },
  loop: {
    icon: 'repeat',
    word: 'loop',
    shape: 'M17 2l4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3',
  },
  project: {
    icon: 'folder',
    word: 'project',
    step: 6,
    many: 'Projects',
    shape:
      'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z',
  },
  skill: {
    icon: 'wand-sparkles',
    word: 'skill',
    shape:
      'M21.64 3.64l-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72M14 7l3 3M5 6v4M19 14v4M10 2v2M7 8H3M21 16h-4M11 3H9',
  },
  pull: {
    icon: 'git-pull-request',
    word: 'pull request',
    shape: 'M15 18a3 3 0 1 0 6 0a3 3 0 1 0 -6 0ZM3 6a3 3 0 1 0 6 0a3 3 0 1 0 -6 0ZM13 6h3a2 2 0 0 1 2 2v7M6 9L6 21',
  },
  terminal: {
    icon: 'terminal',
    word: 'terminal',
    step: 7,
    many: 'Open here',
    shape: 'M4 17 10 11 4 5M12 19L20 19',
  },
  browser: {
    icon: 'globe',
    word: 'browser page',
    step: 7,
    many: 'Open here',
    shape: 'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0ZM12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20',
  },
  phone: {
    icon: 'smartphone',
    word: 'phone',
    step: 7,
    many: 'Open here',
    shape: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-16a2 2 0 0 1 2 -2ZM12 18h.01',
  },
  attachment: {
    icon: 'paperclip',
    word: 'file',
    shape:
      'M13.234 20.252 21 12.3M16 6l-8.414 8.586a2 2 0 0 0 0 2.828 2 2 0 0 0 2.828 0l8.414-8.586a4 4 0 0 0 0-5.656 4 4 0 0 0-5.656 0l-8.415 8.585a6 6 0 1 0 8.486 8.486',
  },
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
