import { type Block, type Document, parse, UNTRUSTED_LIMITS } from 'durian-markdown';
import { holdsRenamed, writtenBack } from '../../contract/durian-fences.ts';
import { configureDurian } from './durian.ts';
import { type SettledFences, settleFences } from './fence-boundaries.ts';
import type { DrawableFyRenderBodiesMap } from './fy-render-data.ts';
import { drawableBodies, fyRenderParseBlock } from './fy-render-parse.ts';
import { heldFenceParseBlocks, holdFences, wordContainer } from './held-fence-parse.ts';
import { LITERAL_CODE_PARSE_INLINES, mayHoldLiteralCode } from './literal-code-match.ts';
import {
  exceedsDocumentBudget,
  exceedsMessageCap,
  exceedsParserBudget,
  exceedsPreParseLimits,
  READ_LIMITS,
} from './limits.ts';
import { mermaidParseBlock } from './mermaid-parse.ts';
import { hasCapErrorBlock } from './over-caps.ts';
import { type GlossaryWord, WORD_LIMITS } from './prose-words.ts';
import { fileUrlPolicy, hypermediaUrlPolicy } from './url-policy.ts';
import { withReferences } from './with-references.ts';

/** One message, read: the document Durian made of it, and the `fy-render` bodies CommonMark found closed in it. */
export interface ReadMessage {
  readonly doc: Document;
  /** The bodies the code slot may draw as blocks ({@link drawableBodies}). */
  readonly drawable: DrawableFyRenderBodiesMap;
}

/**
 * ONE MESSAGE, READ: Durian reads it with no front matter (a message that starts with `---` is Markdown the reader
 * sees), our URL policy and the size cap, and our reference grammar is then laid over its prose. `idPrefix` is this
 * message's own, so its heading ids never collide with another message's. A pure function of its input: the same
 * text and prefix always give the same result.
 *
 * EVERY FENCE'S BOUNDARIES ARE DECIDED BEFORE DURIAN SPLITS THE MESSAGE (`settleFences`): by CommonMark, from
 * micromark's tokens, once. A fence still arriving, or one Durian and CommonMark would end in different places, makes the
 * message plain code from that fence on, so nothing at or after it draws and a partial body is never run; a block draws
 * only where its parsed fence has a real closing delimiter. Durian is given that one decision, not asked again.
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
 * `null` MEANS "SHOW THE TEXT": the message went over one of Durian's six size caps (`over-caps.ts`: the document has its error block), is over a pre-parse limit (`exceedsPreParseLimits`, shown with a note: see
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
  const cited = holdFences(settled.text);
  const uncited = holdFences(settled.text, false);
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
    if (!exceedsDocumentBudget(doc, source) && !hasUnreadReferences(doc.blocks))
      return { doc, drawable: drawableBodies(settled) };
  }
  return null;
}

/** How often one text is read again because Durian refused it for one container; past it the refusal stands. */
const REFUSED_CONTAINERS = 16;

/** `text` with the one container Durian refused the whole text for as the words it is; `null` when it refused nothing, or something else. */
function withoutRefused(text: string, doc: Document): string | null {
  const [first] = doc.blocks;
  return first?.type === 'error' && first.part === null ? wordContainer(text, first.line) : null;
}

/**
 * The text `holdFences` made, read by Durian: a chart (unbounded formulas), a code walk, an animation and a container Durian cannot read
 * are held in it as the code they are (`held-fence-parse.ts`); one it refuses the whole text for is read as words ({@link withoutRefused}). `null` when it is over the parser's budget or one of Durian's caps.
 */
function readDocument(
  text: string,
  words: readonly GlossaryWord[],
  settled: SettledFences,
  idPrefix: string,
  parser: typeof parse,
  file: boolean,
  again = REFUSED_CONTAINERS,
): Document | null {
  if (exceedsParserBudget(text)) return null;
  const doc = parser(text, {
    blocks: [fyRenderParseBlock(settled), mermaidParseBlock(text), ...heldFenceParseBlocks(text)],
    frontMatter: false,
    idPrefix,
    // A MESSAGE IS TEXT NOBODY REVIEWED: Durian's `UNTRUSTED_LIMITS` (smaller YAML and animation caps), never its default `LIMITS`,
    // which is sized for authored pages. Our fixed input budget and the caps of what only we can hand it are laid over them.
    limits: { ...UNTRUSTED_LIMITS, ...READ_LIMITS, ...WORD_LIMITS },
    urlPolicy: file ? fileUrlPolicy : hypermediaUrlPolicy,
    // Offered only to a message that can hold such a span: every other message is read by Durian's own lexer.
    inlines: mayHoldLiteralCode(text) ? LITERAL_CODE_PARSE_INLINES : undefined,
    ...(words.length === 0 ? {} : { glossary: words }),
  });
  // OVER ONE OF DURIAN'S SIX SIZE CAPS (`over-caps.ts`): its error block is not drawn, the message is shown as the text it is.
  if (hasCapErrorBlock(doc.blocks)) return null;
  const less = again > 0 ? withoutRefused(text, doc) : null;
  if (less !== null) return readDocument(less, words, settled, idPrefix, parser, file, again - 1);
  return withReferences(holdsRenamed(text, settled.text) ? writtenBack(doc) : doc);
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
