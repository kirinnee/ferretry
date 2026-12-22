import { describe, expect, test } from 'bun:test';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { type ApprovalFacts, approvalInputOf } from '../../../contract/index.ts';

/**
 * THE CLASS BEHIND THE UNDO SHAPES (the e2e review, rounds 2-3): whatever `Steps` text the reader calls fully reversible, Board's
 * own Markdown parser must not read any `Undo` line as code or raw HTML. The texts are made from the pieces that caused trouble
 * (step markers and their padding, step words that open a block, labelled lines with and without a bullet, every indent, blank
 * lines, CRLF) by a seeded generator, so a failure prints the same text every run.
 */

const TEXTS = 5000;
const SEED = 0x5eed_c65;
const FACTS: ApprovalFacts = {
  kind: 'act',
  subject: 'spec',
  idea: 'agent',
  autonomy: 'own',
  riskTags: [],
  crossedBound: false,
  mitigation: false,
};

/** A small deterministic generator (mulberry32): the same seed gives the same texts. */
const generator = (seed: number) => {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (below: number): number => Math.floor(next() * below);
  const pick = <T>(items: readonly T[]): T => items[int(items.length)] as T;
  return { int, pick, chance: (p: number): boolean => next() < p };
};

const MARKERS = ['1.', '10.', '100.', '2)'] as const;
const PADDING = [' ', ' ', ' ', '  ', '   ', '    ', '     ', '\t', '\t\t', ' \t', '\t '] as const;
const WORDS = [
  'Move the marker.',
  'Move the marker.',
  'Move the marker.',
  '```',
  '~~~ Move it',
  '# Move the marker',
  '> Move the marker',
  '> # Move the marker',
  '<b>',
  '<pre>',
  '***',
  '---',
  '___',
  '- Move the marker',
  '-',
  '+',
  '2. Move the marker',
] as const;
const LABELS = ['Undo: Move the marker back.', 'Undo: Move the marker back.', 'Check: it moved.'] as const;
const BULLETS = ['', '', '- ', '-\t', '-   ', '-      ', '*  ', '+\t\t'] as const;

const stepsText = (random: ReturnType<typeof generator>): string => {
  const eol = random.chance(0.2) ? '\r\n' : '\n';
  const lines: string[] = [];
  for (let step = 0, steps = 1 + random.int(3); step < steps; step++) {
    const marker = random.pick(MARKERS);
    const padding = random.chance(0.6) ? ' ' : random.pick(PADDING);
    const words = random.chance(0.55) ? 'Move the marker.' : random.pick(WORDS);
    const indent = random.chance(0.8) ? random.int(4) : random.int(11);
    lines.push(`${' '.repeat(indent)}${marker}${padding}${words}`);
    // Mostly one Undo and at most one Check, as the strict form wants; the rest is noise around them.
    const labels = random.chance(0.9) ? [LABELS[0], ...(random.chance(0.4) ? [LABELS[2]] : [])] : [random.pick(LABELS)];
    if (random.chance(0.4)) labels.reverse();
    for (const label of labels) {
      if (random.chance(0.3)) lines.push('');
      if (random.chance(0.06)) lines.push(`${' '.repeat(random.int(11))}${random.pick(MARKERS)} Tell the team.`);
      const under = random.chance(0.7) ? marker.length + 1 : random.int(11);
      lines.push(`${' '.repeat(under)}${random.chance(0.75) ? '' : random.pick(BULLETS)}${label}`);
    }
  }
  return lines.join(eol);
};

interface Node {
  readonly type: string;
  readonly value?: string;
  readonly children?: readonly Node[];
}

/** Every `code` or `html` node of the parsed text that holds an Undo line. */
const undoInCode = (markdown: string): string[] => {
  const found: string[] = [];
  const visit = (node: Node): void => {
    if ((node.type === 'code' || node.type === 'html') && /undo[ \t]*:/iu.test(node.value ?? '')) found.push(node.type);
    for (const child of node.children ?? []) visit(child);
  };
  visit(fromMarkdown(markdown) as unknown as Node);
  return found;
};

describe('a Steps text the reader calls reversible never has its Undo in a code or HTML block', () => {
  test(`${TEXTS} seeded texts, at least 200 of them read as reversible`, () => {
    const random = generator(SEED);
    let reversible = 0;
    for (let n = 0; n < TEXTS; n++) {
      const text = stepsText(random);
      const steps = approvalInputOf(FACTS, `## Steps\n\n${text}\n`).steps;
      if (steps.length === 0 || !steps.every(step => step.undo)) continue;
      reversible += 1;
      const inCode = undoInCode(text);
      if (inCode.length > 0)
        throw new Error(
          `read as reversible, but Markdown puts an Undo in ${inCode.join(', ')}:\n${JSON.stringify(text)}`,
        );
    }
    expect(reversible).toBeGreaterThanOrEqual(200);
  });
});
