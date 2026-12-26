import type { BlockDef } from 'durian-markdown';
import { linesOf } from './fence-boundaries.ts';
import { durianAsIs } from './fy-render-parse.ts';

/**
 * A ```mermaid FENCE AS A HOST BLOCK OF OURS, the parser half (the renderer half is `mermaid-slot.tsx`). Durian drew mermaid until
 * 0.6.2 and has no such part since, so the fence keeps its name and its reading here, letter for letter: a comment line
 * `%% @step <title>` starts a step, each step is drawn over the ones before it, and a `%%{…}%%` directive, which could change mermaid's
 * own settings, is dropped. No React in this file: it runs in the Durian worker.
 */
export const MERMAID_BLOCK_NAME = 'mermaid';

/** What the parser hands the component. `head` is what every step begins with; with no `steps` it is the whole diagram. */
export interface MermaidData {
  readonly head: string;
  readonly steps: readonly { readonly title: string; readonly added: string }[];
  readonly generated: string | null;
}

const STEP = /^\s*%%\s*@step\b(.*)$/u;
const DIRECTIVE = /^\s*%%\s*\{/u;
/** Every step is a box on the page, so a diagram of more is one frame. Durian's own cap for a stepped part. */
const MAX_STEPS = 200;
/** Each step draws the text of the ones before it again, so a stepped diagram is that much text in all. Durian's cap on it was the same. */
const MAX_STEPPED_CHARACTERS = 1_000_000;

export function readMermaid(body: string): Omit<MermaidData, 'generated'> {
  const kept = body.split('\n').filter(line => !DIRECTIVE.test(line));
  const steps: { title: string; lines: string[] }[] = [];
  const head: string[] = [];
  for (const line of kept) {
    const step = STEP.exec(line);
    if (step !== null) steps.push({ title: (step[1] ?? '').trim(), lines: [] });
    else (steps.at(-1)?.lines ?? head).push(line);
  }
  if (steps.length > MAX_STEPS || steps.length * body.length > MAX_STEPPED_CHARACTERS)
    return { head: kept.join('\n'), steps: [] };
  return { head: head.join('\n'), steps: steps.map(({ title, lines }) => ({ title, added: lines.join('\n') })) };
}

/** The parser half for one message; `text` is what Durian is given. */
export function mermaidParseBlock(text: string): BlockDef<MermaidData> {
  const lines = linesOf(text);
  return {
    name: MERMAID_BLOCK_NAME,
    parse: input => ({
      ...readMermaid(input.body),
      generated: durianAsIs(lines[input.line - 1], input.body, input.attrs),
    }),
  };
}
