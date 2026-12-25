import { findReferences, type Reference } from '@ferretry/app/references/grammar';
import type { Block, Document } from 'durian-markdown';
import { writtenLanguage } from '../../contract/durian-fences.ts';

/**
 * OUR REFERENCE GRAMMAR, LAID OVER DURIAN'S PARSED TREE.
 *
 * Durian never tokenises a reference: we hand `parse` no inline definitions. This pure function then walks every text
 * node of the parsed document and splits it with the SAME scanner the Markdown reader uses (`findReferences`: one grammar,
 * the same boundaries and escapes, so `bob@example.com` stays an address), into Durian's own `ref` node. Every
 * lexical candidate becomes one; whether it is PROVED is the chip's job at paint (`reference-chip.tsx`), exactly as it was
 * the remark transform's. Nothing here is a claim that a target exists.
 *
 * WHY THE READING MIRRORS `remarkReferences`. Markdown drops a backslash escape before any scanner runs, and the old
 * reader recovered it from source offsets. Durian's tree keeps the escaped character as its own one-character text node
 * beside its neighbours (the lexer merges every other adjacent text), so a RUN of adjacent text nodes is one remark text
 * node, and each one-character punctuation node in it is an escape. The run is scanned as one string and a token whose
 * sigil was escaped is left as prose, which is what the old reader did.
 *
 * ONE DIFFERENCE, AND IT FAILS CLOSED. The old reader refused to link past a character reference (`&amp;`) because it
 * could no longer align the source. Durian has already decoded it, so the first `& < > " '` of a node is where we stop
 * linking, but only when the message holds a character reference at all. A reference after one stays prose.
 *
 * A WORD OF THE WORD LIST IS PART OF ITS RUN (`prose-words.ts`). Durian marks words before this pass, so `@src/cache.ts` arrives in three
 * pieces when `cache` is a word. The run is scanned with the word's text in it: a reference that holds a word is the reference, and a word
 * outside every reference stays a word. (Durian marks a word's first use only, so that use is then not marked elsewhere.)
 *
 * WHAT DURIAN READS SINCE 0.7.0 AND WE DO NOT DRAW IS GIVEN BACK AS IT WAS WRITTEN, in the same walk: a formula, a spark line and a
 * `[[type:name]]` are the words they are, and a code block has the language it was written with (`plainFences`).
 */

/** The inline name our chip is registered under (`HypermediaProse` passes it as the document's one `inlines` entry). */
export const REFERENCE_INLINE = 'fy-ref';
/** Durian's own names for a word of the word list and for a formula or spark line. */
const WORD_INLINE = 'glossary';
const UNDRAWN_INLINES: ReadonlySet<unknown> = new Set(['math', 'spark']);

/** What a reference node carries: the lexical reading, never a proof. */
export interface ReferenceData {
  readonly reference: Reference;
}

export interface Inline {
  readonly t: string;
  readonly v?: string;
  readonly text?: unknown;
  readonly name?: unknown;
  readonly c?: readonly Inline[];
  readonly [field: string]: unknown;
}
interface MdBlock {
  readonly t: string;
  readonly lang?: string;
  readonly c?: readonly Inline[] | readonly MdBlock[];
  readonly items?: readonly { readonly c: readonly MdBlock[] }[];
  readonly head?: readonly (readonly Inline[])[];
  readonly rows?: readonly (readonly (readonly Inline[])[])[];
}

const CHARACTER_REFERENCE = /&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/iu;
const DECODED_CHARACTER = /[&<>"']/u;
const ESCAPABLE = /^[!-/:-@[-`{-~]$/u;

const isWord = (node: Inline): boolean => node.t === 'ref' && node.name === WORD_INLINE;
const textOf = (node: Inline): string => node.v ?? (typeof node.text === 'string' ? node.text : '');

/** The part of `run` between two offsets: a word that is whole in it stays a word, anything else is its text. */
function sliceRun(run: readonly Inline[], from: number, to: number): readonly Inline[] {
  const out: Inline[] = [];
  let at = 0;
  for (const node of run) {
    const text = textOf(node);
    const start = Math.max(from, at);
    const end = Math.min(to, at + text.length);
    if (isWord(node) && start === at && end === at + text.length) out.push(node);
    else if (start < end) {
      const v = text.slice(start - at, end - at);
      const last = out.at(-1);
      if (last?.t === 'text') out[out.length - 1] = { t: 'text', v: textOf(last) + v };
      else out.push({ t: 'text', v });
    }
    at += text.length;
  }
  return out;
}

/** What the scan needs to know of the message: whether it holds a character reference, and which characters it escapes. */
interface Message {
  readonly ambiguous: boolean;
  readonly escapes: (character: string) => boolean;
}

function splitRun(run: readonly Inline[], { ambiguous, escapes }: Message): readonly Inline[] {
  const value = run.map(textOf).join('');
  const escaped = new Set<number>();
  if (run.length > 1) {
    let at = 0;
    run.forEach((node, index) => {
      const text = textOf(node);
      // Beside a word a one-character text may be only what the word left over, so there the message itself is asked.
      const cutByWord = [run[index - 1], run[index + 1]].some(near => near !== undefined && isWord(near));
      if (node.t === 'text' && ESCAPABLE.test(text) && (!cutByWord || escapes(text))) escaped.add(at);
      at += text.length;
    });
  }
  const limit = ambiguous ? value.search(DECODED_CHARACTER) : -1;
  const found = findReferences(value).filter(
    match => !escaped.has(match.start) && (limit === -1 || match.start < limit),
  );
  if (found.length === 0) return run;
  const out: Inline[] = [];
  let cursor = 0;
  for (const match of found) {
    out.push(...sliceRun(run, cursor, match.start));
    const data: ReferenceData = { reference: match.reference };
    out.push({ t: 'ref', name: REFERENCE_INLINE, text: match.raw, data });
    cursor = match.end;
  }
  out.push(...sliceRun(run, cursor, value.length));
  return out;
}

/** A node Durian made of what we do not draw, as the text it was written as; any other node as it is. */
const asWritten = (node: Inline): Inline =>
  node.t === 'reference' || (node.t === 'ref' && UNDRAWN_INLINES.has(node.name))
    ? { t: 'text', v: textOf(node) }
    : node;

/** Reads one run of adjacent text nodes and answers what stands for it: the run itself, or its pieces. */
type RunReader = (run: readonly Inline[]) => readonly Inline[];
interface Walk {
  readonly read: RunReader;
  /** Whether the words of a heading are read too. */
  readonly headings: boolean;
  /** Whether a word of the word list is part of its run, or ends it. */
  readonly words: boolean;
}

function inlines(nodes: readonly Inline[], walk: Walk): readonly Inline[] {
  const out: Inline[] = [];
  let run: Inline[] = [];
  const flush = (): void => {
    if (run.length > 0) out.push(...walk.read(run));
    run = [];
  };
  for (const node of nodes.map(asWritten)) {
    if (node.t === 'text' || (walk.words && isWord(node))) {
      run.push(node);
      continue;
    }
    flush();
    // Emphasis holds prose; a link, code, a key chord and the rest are never read.
    if (node.c === undefined) out.push(node);
    else if (node.t === 'strong' || node.t === 'em' || node.t === 'del')
      out.push({ ...node, c: inlines(node.c, walk) });
    else out.push({ ...node, c: node.c.map(asWritten) });
  }
  flush();
  return out;
}

const cells = (row: readonly (readonly Inline[])[], walk: Walk) => row.map(cell => inlines(cell, walk));

function mdBlocks(blocks: readonly MdBlock[], walk: Walk): readonly MdBlock[] {
  return blocks.map((block): MdBlock => {
    switch (block.t) {
      case 'h':
        return walk.headings ? { ...block, c: inlines((block.c ?? []) as readonly Inline[], walk) } : block;
      case 'p':
      case 'text':
        return { ...block, c: inlines((block.c ?? []) as readonly Inline[], walk) };
      case 'quote':
      case 'callout':
        return { ...block, c: mdBlocks((block.c ?? []) as readonly MdBlock[], walk) };
      case 'list':
        return { ...block, items: (block.items ?? []).map(item => ({ ...item, c: mdBlocks(item.c, walk) })) };
      case 'table':
        return {
          ...block,
          head: cells(block.head ?? [], walk),
          rows: (block.rows ?? []).map(row => cells(row, walk)),
        };
      case 'code':
        return { ...block, lang: writtenLanguage(block.lang ?? '') };
      default:
        return block;
    }
  });
}

interface Container {
  readonly type: string;
  readonly line: number;
  readonly md?: readonly MdBlock[];
  readonly body?: readonly Container[];
  readonly items?: readonly { readonly body: readonly Container[] }[];
  readonly ref?: { readonly text: string };
  /** An error's part and words. */
  readonly part?: unknown;
  readonly message?: string;
}

/** The `[[type:name]]` a block stands for, as written: one nobody resolves, or one Durian refuses for its name (its words begin with it). */
function writtenReference({ type, ref, part, message = '' }: Container): string | undefined {
  if (type === 'reference') return ref?.text ?? '';
  return type === 'error' && part === 'reference' ? message.slice(0, message.indexOf(']]') + 2) : undefined;
}

/** Durian cuts a Markdown text at a `[[type:name]]` on a line of its own; put back as a paragraph, the pieces are one text again. */
function rejoined(blocks: readonly Container[]): readonly Container[] {
  if (!blocks.some(block => writtenReference(block) !== undefined)) return blocks;
  const out: Container[] = [];
  let open = false;
  for (const block of blocks) {
    const written = writtenReference(block);
    const cut = written !== undefined;
    const md: readonly MdBlock[] | undefined = cut
      ? [{ t: 'p', c: [{ t: 'text', v: written }] }]
      : block.type === 'markdown'
        ? block.md
        : undefined;
    const last = out.at(-1);
    if (md !== undefined && last?.type === 'markdown' && (cut || open))
      out[out.length - 1] = { ...last, md: [...(last.md ?? []), ...md] };
    else out.push(md === undefined ? block : { type: 'markdown', line: block.line, md });
    open = cut;
  }
  return out;
}

function blocksOf(blocks: readonly Container[], walk: Walk): readonly Container[] {
  return rejoined(blocks).map(block => {
    if (block.type === 'markdown' && block.md !== undefined) return { ...block, md: mdBlocks(block.md, walk) };
    if (block.type === 'human' && block.body !== undefined) return { ...block, body: blocksOf(block.body, walk) };
    if ((block.type === 'tabs' || block.type === 'accordion') && block.items !== undefined)
      return { ...block, items: block.items.map(item => ({ ...item, body: blocksOf(item.body, walk) })) };
    return block;
  });
}

/**
 * The document with every run of prose text read by `read`: the one walk our references and a plugin's text share. A heading is read
 * only when `headings` says so; code, a fence, a link and every part are never touched, and the input is not changed.
 */
export function mapProseRuns(doc: Document, read: RunReader, headings: boolean, words = false): Document {
  const blocks = blocksOf(doc.blocks as unknown as readonly Container[], { read, headings, words });
  return { ...doc, blocks: blocks as unknown as readonly Block[] };
}

/**
 * The document with every lexical reference in its prose made a `ref` node, and what we do not draw given back as written. Pure: the
 * input is not changed. The result is a new object, which is fine for drawing; the checker and the LLM view are read from the document
 * `parse` returned.
 */
export function withReferences(doc: Document): Document {
  const message: Message = {
    ambiguous: CHARACTER_REFERENCE.test(doc.source),
    escapes: character => doc.source.includes(`\\${character}`),
  };
  return mapProseRuns(doc, run => splitRun(run, message), true, true);
}
