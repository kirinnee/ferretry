import { parseReferenceToken, type PullReference } from '@ferretry/app/references/grammar';
import type { Block, Document, HostBlock, MarkdownBlock } from 'durian-markdown';
import { type Inline, REFERENCE_INLINE, type ReferenceData } from './with-references.ts';

/**
 * WHERE A LIVE BOX STANDS: a token ALONE IN A PARAGRAPH at the top of a text that asked for boxes (a ferret's own message, a ferret's own agenda item:
 * `mergeCards`).
 *
 *   %merge:octo/demo#7    the pull request, which the person merges there. Anywhere else the same token is the link every pull request is.
 *   [[task:F12]]          the task, live. [[board:F12]]: the tasks under it, in their lanes. Durian's own way to name a part that its host keeps, with
 *                         its words in quotes behind the number when there are any. Anywhere else it is the letters it is; `&F12` is the link.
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

/** The block a task's box is drawn by (`task-box-block.tsx`). As with the card, no fence of this name is ever read. */
export const TASK_BOX_BLOCK = 'fy-task-box';

/** What a box shows, as the Board's renderer takes it: one task, or the tasks under one. */
type TaskBoxShows =
  | { readonly kind: 'card'; readonly id: string }
  | { readonly kind: 'children'; readonly parent: string };

export interface TaskBoxBlockData {
  readonly shows: TaskBoxShows;
  /** The words as they were written, for a place where nothing draws the box. */
  readonly text: string;
}

const TASK_BOX = /^\s*\[\[(task|board):([^\]\s"]+)(?:\s+"[^"\n]{0,200}")?\s*\]\]\s*$/u;

/** The box a paragraph of nothing but its token is; `undefined` for every other one. */
function taskBoxOf(block: MarkdownBlock['md'][number]): TaskBoxBlockData | undefined {
  if (block.t !== 'p') return undefined;
  const nodes = block.c as unknown as readonly Inline[];
  if (nodes.some(node => node.t !== 'text')) return undefined;
  const text = nodes.map(node => node.v ?? '').join('');
  const [, what, name = ''] = TASK_BOX.exec(text) ?? [];
  const task = what === undefined ? null : parseReferenceToken(`&${name}`);
  if (task?.kind !== 'task') return undefined;
  return {
    shows: what === 'task' ? { kind: 'card', id: task.id } : { kind: 'children', parent: task.id },
    text: text.trim(),
  };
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

const hostBlock = (name: string, data: MergeCardBlockData | TaskBoxBlockData, line: number): HostBlock => ({
  type: 'host',
  name,
  body: data.text,
  data,
  id: null,
  line,
  attrs: {},
  llm: null,
  llmKind: 'host',
});

export function withLiveBoxes(doc: Document): Document {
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
      const task = taskBoxOf(each);
      const boxes =
        task === undefined
          ? cardsOf(each).map(card => hostBlock(MERGE_CARD_BLOCK, card, block.line))
          : [hostBlock(TASK_BOX_BLOCK, task, block.line)];
      if (boxes.length === 0) {
        prose.push(each);
        continue;
      }
      any = true;
      flush();
      out.push(...boxes);
    }
    flush();
    return out;
  });
  return any ? { ...doc, blocks } : doc;
}
