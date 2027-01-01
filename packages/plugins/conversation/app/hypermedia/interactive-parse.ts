import type { BlockDef } from 'durian-markdown';
import { type InteractiveRead, readInteractive } from '../../contract/interactive.ts';
import { INTERACTIVE_BLOCK_NAME } from '../../contract/interactive-name.ts';
import { durianAsIs } from './durian-as-is.ts';
import { linesOf } from './fence-boundaries.ts';

/** What the parser hands the component: the part as it was read, its source as written, and what Durian itself says of it for another agent. */
export interface InteractiveData {
  readonly read: InteractiveRead;
  readonly body: string;
  readonly title: string;
  readonly generated: string | null;
}

/** The parser half of the interactive part for ONE message (`contract/interactive.ts`): it runs in the Durian worker, so there is no React in it. */
export function interactiveParseBlock(heldText: string): BlockDef<InteractiveData> {
  const lines = linesOf(heldText);
  return {
    name: INTERACTIVE_BLOCK_NAME,
    parse: ({ body, line, attrs }) => ({
      read: readInteractive(body),
      body,
      title: attrs.title ?? '',
      generated: durianAsIs(lines[line - 1], body, attrs),
    }),
  };
}
