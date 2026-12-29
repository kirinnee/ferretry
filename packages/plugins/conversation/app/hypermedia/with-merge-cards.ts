import type { PullReference } from '@ferretry/app/references/grammar';
import type { Block, Document, HostBlock, MarkdownBlock } from 'durian-hypermedia';
import { type Inline, REFERENCE_INLINE, type ReferenceData } from './with-references.ts';

/**
 * WHERE A MERGE CARD STANDS: `%merge:octo/demo#7` ALONE IN A PARAGRAPH at the top of a text that asked for cards (a ferret's own message, a
 * ferret's own agenda item: `mergeCards`). Anywhere else the same token is the link every pull request is.
 *
 * NEVER IN WORDS THAT ARE NOT THE FERRET'S. A quote, a list, a table, a callout, a tab, a fence and a code span are left alone, because that is
 * where a ferret puts what it read: a stranger's issue text must not bring a Merge button into the chat. Pure.
 */

/** The block a card is drawn by (`merge-card-block.tsx`). No fence of this name is ever read: only this file makes one. */
export const MERGE_CARD_BLOCK = 'fy-merge-card';

export interface MergeCardBlockData {
  readonly repo: string;
  readonly number: number;
  /** The token, for a place where nothing draws the card. */
  readonly text: string;
}

const isBreak = (node: Inline): boolean => node.t === 'br' || (node.t === 'text' && node.v?.trim() === '');

function mergeOf(node: Inline): MergeCardBlockData | undefined {
  if (node.t !== 'ref' || node.name !== REFERENCE_INLINE) return undefined;
  const { reference } = node.data as ReferenceData;
  if (reference.kind !== 'pull') return undefined;
  const { merge, repo, number }: PullReference = reference;
  return merge === true ? { repo, number, text: String(node.text) } : undefined;
}

/** The cards of a paragraph that holds merge tokens and nothing else; none for every other one. */
function cardsOf(block: MarkdownBlock['md'][number]): readonly MergeCardBlockData[] {
  if (block.t !== 'p') return [];
  const said = (block.c as unknown as readonly Inline[]).filter(node => !isBreak(node));
  const cards = said.flatMap(node => mergeOf(node) ?? []);
  return cards.length === said.length ? cards : [];
}

const hostBlock = (data: MergeCardBlockData, line: number): HostBlock => ({
  type: 'host',
  name: MERGE_CARD_BLOCK,
  body: data.text,
  data,
  id: null,
  line,
  attrs: {},
  llm: null,
  llmKind: 'host',
});

export function withMergeCards(doc: Document): Document {
  let any = false;
  const blocks = doc.blocks.flatMap((block): Block[] => {
    if (block.type !== 'markdown') return [block];
    const out: Block[] = [];
    let prose: MarkdownBlock['md'] = [];
    const flush = (): void => {
      if (prose.length > 0) out.push({ ...block, md: prose });
      prose = [];
    };
    for (const each of block.md) {
      const cards = cardsOf(each);
      if (cards.length === 0) {
        prose.push(each);
        continue;
      }
      any = true;
      flush();
      out.push(...cards.map(card => hostBlock(card, block.line)));
    }
    flush();
    return out;
  });
  return any ? { ...doc, blocks } : doc;
}
