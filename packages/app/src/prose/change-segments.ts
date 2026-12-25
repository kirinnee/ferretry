/**
 * HOW A CHANGE IS DRAWN: the blocks of one part, compared, grouped into what a reader sees. Runs of blocks both versions share
 * collapse into one line that counts them; each run of blocks that moved is ONE group, the old blocks on the left and the new on the
 * right (stacked on a phone), so a rewritten paragraph sits beside the paragraph it replaced. The compare itself is the caller's
 * (Asks' `diffBlocks`): the shell holds no diff engine.
 */

export interface ChangeBlock {
  readonly kind: 'same' | 'removed' | 'added';
  readonly text: string;
}

export type ChangeSegment =
  | { readonly kind: 'same'; readonly blocks: number }
  | { readonly kind: 'moved'; readonly removed: readonly string[]; readonly added: readonly string[] };

export const changeSegments = (blocks: readonly ChangeBlock[]): readonly ChangeSegment[] => {
  const out: ChangeSegment[] = [];
  let moved: { removed: string[]; added: string[] } | undefined;
  const flush = (): void => {
    if (moved !== undefined) out.push({ kind: 'moved', ...moved });
    moved = undefined;
  };
  for (const block of blocks) {
    if (block.kind === 'same') {
      flush();
      const last = out.at(-1);
      if (last?.kind === 'same') out[out.length - 1] = { kind: 'same', blocks: last.blocks + 1 };
      else out.push({ kind: 'same', blocks: 1 });
    } else {
      moved ??= { removed: [], added: [] };
      (block.kind === 'removed' ? moved.removed : moved.added).push(block.text);
    }
  }
  flush();
  return out;
};
