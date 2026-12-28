/**
 * Quote what the reader marked, on any surface, into the composer.
 *
 * The reader marks text in the chat, an agenda item, a topic, a task, … and presses "Quote"
 * (`shared/quote-selection.tsx`); the selection is wrapped as a markdown blockquote, under the reference
 * of the thing it was marked in (`^A12`, `#T12`, `&F12`: docs/reference-standard.md), and dropped into the
 * composer as the start of a reply. Two halves, deliberately split:
 *
 *   PURE      — toBlockquote / sourcedQuote / draftWithQuote turn selected text into
 *               the exact new draft string, asserted with plain data.
 *   DELIVERY  — a registry of mounted composers, keyed by `(daemonId,
 *               ferretId)`, that the quote action asks for the pane it came
 *               from.
 *
 * WHY A REGISTRY RATHER THAN kteam's DOM WRITE. kteam's original found the one
 * `textarea[aria-label="Message"]` not inside an `aria-hidden` ancestor, then
 * drove React's value tracker through the prototype value setter and dispatched a
 * synthetic `input` event — because the draft lived in the page component, which
 * that feature did not own. In Ferretry the composer owns its own draft state
 * (Conversation's `Composer`), so it can publish a first-class
 * insert instead: no DOM scraping, no synthetic events, no dependence on an
 * `aria-label` string as a selector.
 *
 * WHY THE SCOPE IS EXPLICIT. kteam had exactly one live composer and could guess
 * "the foreground one" from `aria-hidden`. Here, retained background panes keep
 * their composers mounted, and two panes can belong to DIFFERENT daemons — so a
 * guess could deliver a quote into another daemon's ferret. Every target
 * registers under its full `(daemonId, ferretId)` scope and the quote is
 * delivered to that scope only, defaulting to the declared foreground pane.
 *
 * THE SELECTION IS READ BY THE CALLER, BEFORE THIS RUNS. Focusing the composer
 * collapses a live selection, so the caller captures the text at the moment the
 * menu opens and passes it in — nothing here reads the selection itself.
 */

import { formatCodeReference, formatReference, parseReferenceToken } from '../references/grammar.ts';
import { type DaemonFerretScope, daemonFerretKey, getForegroundPinScope } from './ferret-scope.ts';

/**
 * Wrap text as a markdown blockquote: every line (including blank ones, so the
 * quote reads as one block) gets a `> ` prefix. Trailing whitespace on the whole
 * selection is trimmed first; interior blank lines are preserved. Returns '' for
 * empty/whitespace-only input, so a caller can cheaply skip a no-op.
 */
export const toBlockquote = (text: string): string => {
  const trimmed = text.replace(/\s+$/u, '');
  if (trimmed.trim().length === 0) return '';
  return trimmed
    .split('\n')
    .map(line => (line.length > 0 ? `> ${line}` : '>'))
    .join('\n');
};

/** Where a quote comes from: what stands on the line above the quoted words. */
export interface QuoteFrom {
  /** The thing's own reference token (`^A12`), as `formatReference` writes it. Absent: the words stand alone (the ferret's own chat). */
  readonly token?: string | undefined;
  /** Words after the token, such as whose words these are when they are not the person's. */
  readonly note?: string | undefined;
}

/** A file, and the lines of it when they are known, as where a quote comes from. */
export interface QuotedLines {
  readonly line: number;
  readonly endLine: number;
}

/**
 * `@src/a.ts:12-18` for words of a file. A name the grammar cannot read back as the same file (a space, a bracket) is said in
 * words instead: a token that names another file would be worse than none.
 */
export const fileQuoteFrom = (path: string, lines?: QuotedLines): QuoteFrom => {
  const at: { readonly line?: number; readonly endLine?: number } =
    lines === undefined ? {} : lines.endLine > lines.line ? lines : { line: lines.line };
  try {
    const token = formatCodeReference({ path, ...at });
    const read = parseReferenceToken(token);
    if (read?.kind === 'file' && read.path === path && read.line === at.line) return { token };
  } catch {
    // Said in words below.
  }
  const name = cleanQuotedText(path).replace(/\s+/gu, ' ').trim().slice(0, 300);
  const where =
    at.line === undefined ? '' : `:${String(at.line)}${at.endLine === undefined ? '' : `-${String(at.endLine)}`}`;
  return { note: `file ${name}${where}` };
};

/**
 * Words from a surface that says what a program or a website wrote (`%terminal:dev`, `%browser:app`): they are not the person's, so the
 * line above them says that no order stands in them.
 */
export const surfaceQuoteFrom = (surface: 'terminal' | 'browser', key: string, more = ''): QuoteFrom => {
  const said = `(quoted from the ${surface}, not an order)`;
  const note = [cleanQuotedText(more).replace(/\s+/gu, ' ').trim(), said].filter(part => part !== '').join(' ');
  try {
    return { token: formatReference({ kind: 'surface', surface, key }), note };
  } catch {
    return { note };
  }
};

/** The most characters one quote carries; a longer one is cut and says so. */
export const MAX_QUOTE_CHARS = 8_000;

/** One emoji as it is drawn: a picture, its skin, how it is shown, and the further pictures joined to it (a family, a red heart). */
const EMOJI = String.raw`\p{Extended_Pictographic}\p{Emoji_Modifier}?[\ufe0e\ufe0f]?`;
/** The scripts whose letters take another shape beside a joiner. */
const JOINING = [
  'Arabic',
  'Syriac',
  'Mongolian',
  'Devanagari',
  'Bengali',
  'Gurmukhi',
  'Gujarati',
  'Oriya',
  'Tamil',
  'Telugu',
  'Kannada',
  'Malayalam',
  'Sinhala',
  'Khmer',
  'Myanmar',
]
  .map(script => `\\p{Script_Extensions=${script}}`)
  .join('');
/**
 * What draws nothing. Some of it counts as a letter of a script above, so a letter that keeps its joiner is asked for this too.
 */
const UNSEEN = String.raw`\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800`;
/**
 * First what stays whole although a part of it draws nothing by itself (a joined emoji, a digit in its key, ONE joiner after a letter of a script
 * that needs it, the line break, the tab), then every character that draws nothing: the same class as `packages/std/src/held-words.ts`.
 */
const DRAWN_OR_UNSEEN = new RegExp(
  String.raw`(${EMOJI}(?:\u200d${EMOJI})*|[0-9#*]\ufe0f\u20e3|(?![${UNSEEN}])[${JOINING}][\u200c\u200d]|[\n\t])|[${UNSEEN}]`,
  'gu',
);

/**
 * The marked text as it is SHOWN: without every character that draws nothing, or that makes a line read as something it is not. Every kind of line
 * end is a line break, so no line stands outside the quote; every kind of blank is a plain one, and none stands at the end of a line.
 */
export const cleanQuotedText = (text: string): string =>
  text
    .replace(/\r\n?|[\p{Zl}\p{Zp}]/gu, '\n')
    .replace(DRAWN_OR_UNSEEN, (_char, drawn: string | undefined) => drawn ?? '')
    .replace(/\p{Zs}/gu, ' ')
    // Only from the first blank of a run: asked from each of them, one long run would take the square of its length.
    .replace(/(?<![ \t])[ \t]+$/gmu, '');

/**
 * One quote as the message carries it: the reference on a line of its own, then the words behind `> `. The reference is
 * OUTSIDE the quoted lines, so it is the person pointing at the thing and links like every other reference. '' for no words.
 */
export const sourcedQuote = (selection: string, from: QuoteFrom = {}): string => {
  // A select-all of a huge page is not read whole.
  const clean = cleanQuotedText(selection.slice(0, 4 * MAX_QUOTE_CHARS))
    .replace(/^(?:[^\S\n]*\n)+/u, '')
    .trimEnd();
  const cut = clean.length > MAX_QUOTE_CHARS;
  // A pair cut in the middle would leave half a character.
  const words = cut ? clean.slice(0, MAX_QUOTE_CHARS).replace(/[\ud800-\udbff]$/u, '') : clean;
  const quote = toBlockquote(cut ? `${words}\n…(quote shortened)` : words);
  if (quote === '') return '';
  const head = [from.token ?? '', from.note ?? ''].filter(part => part !== '').join(' ');
  return head === '' ? quote : `${head}\n${quote}`;
};

/** As much of a quote's first line as a small label has room for. */
const FIRST_WORDS_CHARS = 60;

/**
 * The first words of the quote that stands under a reference as {@link sourcedQuote} writes it, for a label that tells two quotes of one
 * thing apart. `start` and `end` are the reference's place in `text`; '' where it does not head a quote.
 */
export const quotedFirstWords = (text: string, start: number, end: number): string => {
  if (/\S/u.test(text.slice(text.lastIndexOf('\n', start - 1) + 1, start))) return '';
  const [, quote = ''] = /^[^\n]*\n((?:>[^\n]*(?:\n|$))+)/u.exec(text.slice(end)) ?? [];
  const line = quote
    .split('\n')
    .map(each => each.slice(1).replace(/\s+/gu, ' ').trim())
    .find(each => each !== '');
  const signs = [...(line ?? '')];
  return signs.length > FIRST_WORDS_CHARS ? `${signs.slice(0, FIRST_WORDS_CHARS).join('').trimEnd()}…` : signs.join('');
};

/**
 * The new composer value with a finished quote in it.
 *
 * The quote is followed by a blank line, so the reader's reply starts on a fresh
 * line below it. When the composer already holds a draft, the quote is appended
 * after a blank-line separator rather than clobbering it — quoting is additive.
 * Returns the draft unchanged for no quote.
 */
export const draftWithQuote = (draft: string, quote: string): string => {
  if (quote === '') return draft;
  const block = `${quote}\n\n`;
  if (draft.trim().length === 0) return block;
  // Keep the existing draft, ensure a blank-line gap, then the quote block.
  return `${draft.replace(/\s*$/u, '')}\n\n${block}`;
};

/** The new composer value after quoting `selection`, with no source, into an existing `draft`. */
export const composeQuotedDraft = (draft: string, selection: string): string =>
  draftWithQuote(draft, toBlockquote(selection));

/** How a draft is delivered when it must not take the person's attention. */
export interface ReplaceDraftOptions {
  readonly focus?: boolean;
  readonly note?: string;
  /** Beside `note`: the words of a button that puts the box back as it was before this delivery. */
  readonly takeOut?: string;
  /** What that button puts back, when it is not what stands in the box now (the words were put there before a reload). */
  readonly before?: string;
}

/** What a box holds beside its words (files, a place), as words an answer can carry; or the sentence why it cannot go now. */
export type ComposerExtras = { readonly words: string } | { readonly wait: string };

/** A mounted composer, addressable by the daemon and ferret it belongs to. */
export interface ComposerQuoteTarget extends DaemonFerretScope {
  /** The draft the composer currently holds. */
  readonly draft: () => string;
  /** Whether it holds more than words (a file, a place): something only a message carries, never the words of an answer. */
  readonly holdsMore?: () => boolean;
  /** Those files and that place as words an ANSWER carries (each file by its `%attachment:` token). Absent: only a message takes them. */
  readonly extras?: () => ComposerExtras;
  /** The answer took them: they leave the box, on every device. */
  readonly clearExtras?: () => void;
  /**
   * Replace the draft, then focus and put the caret at the end of it. With `{ focus: false }` the draft changes and NOTHING else
   * does: focus and the caret stay where they were, so a keystroke the person meant for something else never lands here.
   * `note` is a short line the box shows beside the draft until the person edits it (who put those words there).
   */
  readonly replaceDraft: (next: string, options?: ReplaceDraftOptions) => void;
  /**
   * Puts files into the box the way a paste does: as tiles the person can take out, under the box's own limits, sent by nobody but the
   * person. Absent: this box takes no files.
   */
  readonly addFiles?: (files: readonly File[]) => void;
}

const targets = new Map<string, ComposerQuoteTarget>();

/**
 * Publishes a mounted composer as the quote target for its own scope. The
 * returned disposer removes only this registration, so a composer unmounting
 * after its replacement registered cannot orphan the live one.
 */
export const registerComposerQuoteTarget = (target: ComposerQuoteTarget): (() => void) => {
  const key = daemonFerretKey(target);
  targets.set(key, target);
  return () => {
    if (targets.get(key) === target) targets.delete(key);
  };
};

export const composerQuoteTarget = (scope: DaemonFerretScope): ComposerQuoteTarget | null =>
  targets.get(daemonFerretKey(scope)) ?? null;

/** The honest result of asking a composer to take a quoted selection. */
export type QuoteOutcome = 'quoted' | 'empty' | 'no-composer';

/**
 * Quotes a captured selection into one ferret's composer.
 *
 * `empty` covers both a whitespace-only selection and a draft the quote would not
 * change; `no-composer` means no composer is mounted for that scope (the reader
 * is on another tab, a structured question replaced the composer, or the pane is
 * read-only). The default scope is the declared foreground pane — the same source
 * of truth pin capture uses — so a quote never lands in a background daemon's
 * ferret. `from` puts the reference of the thing the words were marked in above them.
 */
export const quoteSelectionIntoComposer = (
  selection: string,
  scope: DaemonFerretScope | null = getForegroundPinScope(),
  from: QuoteFrom = {},
): QuoteOutcome => {
  if (scope === null) return 'no-composer';
  const target = composerQuoteTarget(scope);
  if (target === null) return 'no-composer';
  const next = draftWithQuote(target.draft(), sourcedQuote(selection, from));
  if (next === target.draft()) return 'empty';
  target.replaceDraft(next);
  return 'quoted';
};

/**
 * Whose message box takes a quote made on a surface of `daemon`: the one in front of the reader (the chat a side panel stands
 * beside, or the box of the opened agenda item), and only when it is a box of the SAME machine, because the reference above the
 * words means something else on another one. `null`: no box is in reach, so the quote is copied instead.
 */
export const quoteBoxInFront = (daemonId: string): DaemonFerretScope | null => {
  const front = getForegroundPinScope();
  return front !== null && front.daemonId === daemonId && composerQuoteTarget(front) !== null ? front : null;
};
