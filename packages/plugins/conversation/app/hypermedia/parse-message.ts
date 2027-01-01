import { type Block, type Document, parse, UNTRUSTED_LIMITS } from 'durian-markdown';
import { unshownInWalk } from '../../contract/code-walk-words.ts';
import {
  asCodeFences,
  DIAGRAM_WORDS,
  DRAWN_PART_WORDS,
  DURIAN_FENCE,
  durianCloser,
  holdsRenamed,
  writtenBack,
} from '../../contract/durian-fences.ts';
import { MEDIA_PREFIXES } from '../../contract/media-addresses.ts';
import { undrawnChart } from './chart-limits.ts';
import { configureDurian } from './durian.ts';
import { settleFences } from './fence-boundaries.ts';
import { heldFenceParseBlocks, holdFences, holdWalks, wordContainer } from './held-fence-parse.ts';
import { interactiveParseBlock } from './interactive-parse.ts';
import { LITERAL_CODE_PARSE_INLINES, mayHoldLiteralCode } from './literal-code-match.ts';
import {
  exceedsDocumentBudget,
  exceedsMessageCap,
  exceedsParserBudget,
  exceedsPreParseLimits,
  READ_LIMITS,
} from './limits.ts';
import { type GlossaryWord, WORD_LIMITS } from './prose-words.ts';
import { fileUrlPolicy, hypermediaUrlPolicy } from './url-policy.ts';
import { withReferences } from './with-references.ts';

/** One message, read: the document Durian made of it. */
export interface ReadMessage {
  readonly doc: Document;
}

/**
 * ONE MESSAGE, READ: Durian reads it with no front matter (a message that starts with `---` is Markdown the reader
 * sees), our URL policy and the size cap, and our reference grammar is then laid over its prose. `idPrefix` is this
 * message's own, so its heading ids never collide with another message's. A pure function of its input: the same
 * text and prefix always give the same result.
 *
 * A FENCE THAT IS STILL OPEN IS CODE TO THE END OF THE TEXT (`settleFences`), so nothing at or after it is drawn and half a part never runs.
 *
 * THIS MODULE RUNS IN THE DURIAN WORKER (`durian-worker.ts`) AND NOWHERE ELSE IN THE PRODUCT: nothing on the page's main
 * thread reads a message with Durian (`tests/unit/app/hypermedia/durian-main-thread.test.ts` holds the import graph to
 * that), because a parse can take far longer than a frame and only a worker can be stopped. So it imports no React and no
 * shell: its inputs and its result are plain data.
 *
 * `arriving` is true for the tail of a message still streaming in: a closing delimiter that is its last line is not yet
 * one (the rest of that line may turn it into content), so that fence stays open and inert until the line ends. A final
 * message is read as written.
 *
 * `null` MEANS "SHOW THE TEXT": the message is over a pre-parse limit (`exceedsPreParseLimits`, shown with a note: see
 * `plain-fallback.tsx`), or over the author's cap (`exceedsMessageCap`, counted on the bytes written), or
 * the text Durian would be given is over the parser's fixed budget (`exceedsParserBudget`: normalising line endings and NULs
 * and holding fences all change the size). Either way the message is shown as the text it is, never answered with Durian's
 * own "the page is too big" error (`limits.ts`). It also means the document Durian made is out of proportion to the message
 * (`exceedsDocumentBudget`): a small input that grew into a huge tree is never sent across to the page.
 */
export function readMessage(
  source: string,
  idPrefix: string,
  arriving = false,
  /** Durian's parser: only a test hands another (a stub that is slow, or that expands), so the time budget and the size budget can be proved. */
  parser: typeof parse = parse,
  /** The text is a FILE's: the pre-parse limits do not apply to it (the worker's time budget and the author's cap decide), the chat keeps them. */
  file = false,
  /** The word list the text is read with ({@link readDocument}); none reads exactly as before there were words. */
  words: readonly GlossaryWord[] = [],
): ReadMessage | null {
  if (exceedsMessageCap(source)) return null;
  // THE PRE-PARSE LIMITS come first, before anything reads the text but the limit check itself (`exceedsPreParseLimits`).
  if (!file && exceedsPreParseLimits(source)) return null;
  configureDurian();
  const settled = settleFences(source, arriving);
  const cited = holdFences(settled);
  const uncited = holdFences(settled, false);
  // A list of references and a word list both add to the document what the message does not hold (a card for every mark), so a document
  // over its budget is read once more without them: they never cost a message its drawing.
  const readings = [
    ...(words.length === 0 ? [] : [{ text: cited, words }]),
    { text: cited, words: [] },
    ...(uncited === cited ? [] : [{ text: uncited, words: [] }]),
  ];
  for (const reading of readings) {
    const doc = readDocument(reading.text, reading.words, settled, idPrefix, parser, file);
    if (doc === null) return null;
    if (!exceedsDocumentBudget(doc, source) && !hasUnreadReferences(doc.blocks)) return { doc };
  }
  return null;
}

/** How often one text is read again because of a container or a part Durian could not read; past it what it answered stands. */
const READ_AGAIN = 16;

/** What a block may hold that this file looks into: the blocks inside a container, and what a part of {@link DRAWN_PART_WORDS} read. */
interface Read {
  readonly type: string;
  readonly line: number;
  readonly part?: string | null;
  readonly body?: unknown;
  readonly items?: readonly { readonly body: readonly Read[] }[];
  readonly data?: PartRead;
  /** What a state, class or ER diagram cannot be drawn for. */
  readonly refused?: readonly unknown[];
  /** What a code walk shows, step by step. */
  readonly steps?: readonly { readonly error?: string | null }[];
}

/** Where the parts say what is wrong in them: each has one or two of these. */
interface PartRead {
  readonly errors?: readonly unknown[];
  /** Read as no such part: a `diff` with no hunk, an `http` text that is no message. */
  readonly plain?: boolean;
  /** Settings after the word that the part does not have (`venn`, `wardley`). */
  readonly attrs?: readonly unknown[];
  /** A formula nobody can read (`math`). */
  readonly problem?: string;
  /** The mistakes and the warnings of a `stacktrace`. */
  readonly issues?: readonly { readonly level?: string }[];
  /** The author's own question to the data, which cannot be answered (`explore`). */
  readonly queryError?: string | null;
}

const readWrong = ({ errors = [], plain = false, attrs = [], problem, issues = [], queryError }: PartRead): boolean =>
  errors.length > 0 ||
  plain ||
  attrs.length > 0 ||
  problem !== undefined ||
  (queryError ?? null) !== null ||
  issues.some(each => each.level !== 'warn');

/** A code walk with no step, or with one whose code is not in the fence: it names a file of a repository, which a text here does not have. */
const walksNowhere = (steps: NonNullable<Read['steps']>): boolean =>
  steps.length === 0 || steps.some(step => (step.error ?? null) !== null);

/** Whether the code walk that opens on line `open` holds words it would not show: no word of a text goes without a trace. */
function hidesWords(lines: readonly string[], open: number): boolean {
  const [, , ticks = '', , opening = ''] = DURIAN_FENCE.exec(lines[open] ?? '') ?? [];
  const close = durianCloser(lines, open, ticks);
  return unshownInWalk(opening, lines.slice(open + 1, close < 0 ? undefined : close)) !== undefined;
}

/** The words whose part may turn out not to be one: {@link DRAWN_PART_WORDS}, the diagrams, the chart, the animation and the code walk. */
const mayBeMisread = (word: string): boolean =>
  word === 'chart' ||
  word === 'animation' ||
  word === 'codewalk' ||
  DIAGRAM_WORDS.has(word) ||
  DRAWN_PART_WORDS.has(word);

/** The lines (counted from 0) of the drawn parts Durian refused, read with a mistake, or read as no such part (a `diff` with no hunk), and of the charts that are not drawn. */
function misreadParts(blocks: readonly Read[], lines: readonly string[]): readonly number[] {
  return blocks.flatMap(block => {
    if (block.type === 'human') return misreadParts(block.body as readonly Read[], lines);
    if (block.type === 'tabs' || block.type === 'accordion' || block.type === 'columns')
      return (block.items ?? []).flatMap(item => misreadParts(item.body, lines));
    const refused = block.type === 'error' && mayBeMisread(block.part ?? '');
    const wrong =
      (DRAWN_PART_WORDS.has(block.type) && readWrong(block.data ?? {})) ||
      (DIAGRAM_WORDS.has(block.type) && (block.refused ?? []).length > 0) ||
      (block.type === 'codewalk' && (walksNowhere(block.steps ?? []) || hidesWords(lines, block.line - 1)));
    return refused || wrong || undrawnChart(block as Block) ? [block.line - 1] : [];
  });
}

/**
 * `text` without what Durian could not read, for one more reading: the one container it refused the whole text for as the words it is, or every
 * part with a mistake in it as the code it is. `null` when there is nothing to change. ONE BAD PART NEVER COSTS THE TEXT AROUND IT.
 */
function withoutMisread(text: string, doc: Document): string | null {
  const [first] = doc.blocks;
  if (first?.type === 'error' && first.part === null) return wordContainer(text, first.line);
  const misread = misreadParts(doc.blocks as readonly unknown[] as readonly Read[], text.split('\n'));
  if (misread.length === 0) return null;
  const held = holdWalks(text, misread);
  const again = asCodeFences(held.text, held.others);
  return again === text ? null : again;
}

/**
 * The text `holdFences` made, read by Durian: a container Durian cannot read
 * is held in it as the code it is (`held-fence-parse.ts`); one it refuses the whole text for is read as words, and a part with a mistake in it as code ({@link withoutMisread}). `null` when it is over the parser's budget.
 */
function readDocument(
  text: string,
  words: readonly GlossaryWord[],
  settled: string,
  idPrefix: string,
  parser: typeof parse,
  file: boolean,
  again = READ_AGAIN,
): Document | null {
  if (exceedsParserBudget(text)) return null;
  const doc = parser(text, {
    blocks: [interactiveParseBlock(text), ...heldFenceParseBlocks(text)],
    frontMatter: false,
    idPrefix,
    // A MESSAGE IS TEXT NOBODY REVIEWED: Durian's `UNTRUSTED_LIMITS` (smaller YAML and animation caps), never its default `LIMITS`,
    // which is sized for authored pages. Our fixed input budget and the caps of what only we can hand it are laid over them.
    limits: { ...UNTRUSTED_LIMITS, ...READ_LIMITS, ...WORD_LIMITS },
    urlPolicy: file ? fileUrlPolicy : hypermediaUrlPolicy,
    // A file of the ferret's keeps its address, and only the surface's own reader is ever asked for it (`use-media.ts`).
    mediaPrefixes: MEDIA_PREFIXES,
    // Offered only to a message that can hold such a span: every other message is read by Durian's own lexer.
    inlines: mayHoldLiteralCode(text) ? LITERAL_CODE_PARSE_INLINES : undefined,
    ...(words.length === 0 ? {} : { glossary: words }),
  });
  const less = again > 0 ? withoutMisread(text, doc) : null;
  if (less !== null) return readDocument(less, words, settled, idPrefix, parser, file, again - 1);
  return withReferences(holdsRenamed(text, settled) ? writtenBack(doc) : doc);
}

/** Whether a references list came out empty: Durian could not read what our reader could, so its source must be shown instead. */
const hasUnreadReferences = (blocks: readonly Block[]): boolean =>
  blocks.some(block =>
    block.type === 'human'
      ? hasUnreadReferences(block.body)
      : (block.type === 'error' && block.part === 'references') ||
        (block.type === 'references' && block.data.entries.length === 0),
  );

/** The document of {@link readMessage}, or `null` when the message is shown as text. */
export const parseMessage = (source: string, idPrefix: string): Document | null =>
  readMessage(source, idPrefix)?.doc ?? null;
