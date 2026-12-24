import type { CommonMarkFence } from './fence-boundaries.ts';

/**
 * WHAT A `fy-render` BLOCK IS AS DATA, with nothing that reads one: the name, what the parser hands the component, and the keys
 * the code slot matches a body by. The TRANSCRIPT imports only this (its first load carries no `fy-render` grammar; the whole chat
 * still loads it through `chat/reference-surface.ts`, whose fences draw a block). The parser (`fy-render-parse.ts`) runs in the Durian
 * worker with the grammar's reader (`fy-render-read-body.ts`).
 */

export const FY_RENDER_BLOCK_NAME = 'fy-render';

/** What the parser hands the component: whether the body is a block, and the body itself, as written. */
export interface FyRenderHostData {
  readonly ok: boolean;
  readonly body: string;
  /** Why it is plain code, when it is (the parser's own words, or the opening line's). */
  readonly reason: string | null;
  /** The description the author wrote, when it is a block: what another agent reads in its place. */
  readonly alt: string | null;
  /** The block is a look for the app (an `html` block whose text is a face file): the placeholder on a slow line says so. */
  readonly face?: boolean;
  /** The text Durian makes of this fence for an LLM when the author wrote none, or null: see {@link durianAsIs}. */
  readonly generated: string | null;
}

/**
 * Is this CommonMark fence a block that may be read at all: opened as EXACTLY ` ```fy-render ` (no metadata) AND ended
 * by a real closing delimiter. CommonMark decided both (`fence-boundaries.ts`: indent, containers, tabs, a closer
 * indented four columns, a fence a container or the end of the text cut off); nothing here looks at a line again.
 */
export const isClosedFyRender = (fence: CommonMarkFence | undefined): fence is CommonMarkFence =>
  fence !== undefined && fence.info === FY_RENDER_BLOCK_NAME && fence.meta === '' && fence.close !== null;

/**
 * What the code slot is told is drawable ({@link drawableBodies}): a key that ignores indentation, and the bodies that
 * share it, each once, in the order their fences were written.
 */
export type DrawableFyRenderBodiesMap = ReadonlyMap<string, readonly string[]>;

/**
 * How the code slot's text is matched to CommonMark's body: EXACTLY, but for the one thing the Markdown renderer spells
 * its own way, the indent of each line (a tab-indented list item) and the newline that ends the text. Every other
 * character, whitespace inside a line included, must be the same, so two blocks that differ only by a space are two keys.
 */
export const bodyKey = (text: string): string =>
  text
    .replace(/\n+$/u, '')
    .split('\n')
    .map(line => line.replace(/^[ \t]+/u, ''))
    .join('\n');
