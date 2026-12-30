import type { ProseTerm } from '@ferretry/app';

/**
 * THE WORD LIST A TEXT IS READ WITH: a surface hands its words (`terms`), and this makes of them the list Durian's parser takes as its
 * host `glossary`. Durian then marks the first use of each in every section (a section starts at a heading of level 1 or 2), whole words
 * only, never in code, a link or a heading, and draws the meaning. It matches a word as it is given (only the first letter may be in
 * either case), so a plural or another spelling is an alias.
 *
 * The list travels as ONE STRING, its JSON, '' for no words: equal words are then equal by value wherever they are compared (a render, the
 * key a read document is kept under, the ask the worker gets), whatever array they came in.
 *
 * NOTHING IS DROPPED IN SILENCE THAT COULD BE SHOWN: Durian leaves out a word whose meaning is over its cap, so a long one is cut here.
 */
export interface GlossaryWord {
  readonly term: string;
  readonly aliases?: readonly string[];
  readonly def: string;
}

/**
 * The glossary caps of a read with words. They are Durian's for authored pages, not the smaller ones for a stranger's text: no text can
 * bring words of its own (`glossary` fences and front matter are not read here), only our own surfaces can. More aliases, for the plurals.
 */
export const WORD_LIMITS = { glossaryTerms: 200, glossaryLabel: 100, glossaryDef: 600, glossaryAliases: 12 } as const;

const oneLine = (text: string): string => text.replace(/\s+/gu, ' ').trim();
const cut = (text: string, most: number): string =>
  text.length <= most ? text : `${text.slice(0, most - 1).trimEnd()}…`;
const named = (text: string): boolean => text !== '' && text.length <= WORD_LIMITS.glossaryLabel;
/**
 * The line under a meaning is PLAIN TEXT. Durian reads a card's def with four forms only: `code`, **bold**, *italic* and [text](address), and
 * knows no backslash, so none is written. What a name can bring of those four is taken out of it, and nothing else is touched (a dash, a
 * bracket, a bare address or a tag are plain text there already): the `](` of a link gets a zero-width space between the two signs, a star
 * becomes the asterisk operator (U+2217) and a backtick the modifier letter grave (U+02CB). It is done after the cut, so the cut is of the
 * name as written, and each sign stays one letter, so the length that counts against the card does not move.
 */
const plain = (text: string): string =>
  text.replaceAll('](', ']\u200B(').replaceAll('*', '\u2217').replaceAll('`', '\u02CB');

/** The words of `terms` as Durian reads them. Where a word came from is the last line of its card. */
export function proseWords(terms: readonly ProseTerm[] | undefined): string {
  const words = (terms ?? []).flatMap((each): GlossaryWord[] => {
    const term = oneLine(each.term);
    const meaning = oneLine(each.meaning);
    if (!named(term) || meaning === '') return [];
    const from = each.from === undefined ? '' : plain(cut(oneLine(each.from), 120));
    const room = WORD_LIMITS.glossaryDef - (from === '' ? 0 : from.length + 1);
    const aliases = (each.aliases ?? []).map(oneLine).filter(named).slice(0, WORD_LIMITS.glossaryAliases);
    return [
      {
        term,
        ...(aliases.length === 0 ? {} : { aliases }),
        def: from === '' ? cut(meaning, room) : `${cut(meaning, room)}\n${from}`,
      },
    ];
  });
  return words.length === 0 ? '' : JSON.stringify(words.slice(0, WORD_LIMITS.glossaryTerms));
}

/** The list {@link proseWords} wrote, in the worker. */
export const readWords = (words: string): readonly GlossaryWord[] =>
  words === '' ? [] : (JSON.parse(words) as readonly GlossaryWord[]);
