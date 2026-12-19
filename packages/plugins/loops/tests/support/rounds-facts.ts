import { createHash } from 'node:crypto';
import type { TaskFacts } from '../../daemon/lib/rounds/ports.ts';

export const SPEC = `# Make spec

## Goal

Refuse a blank name.

## Done when

- G1: a blank name writes no row
- G2: lint is clean

## Built check

- run: bun test packages/x (proves G1)
- check: lint (proves G2)
`;

export const HEAD_0 = '0'.repeat(40);
export const HEAD_A = 'a'.repeat(40);
export const HEAD_B = 'b'.repeat(40);
export const HEAD_C = 'c'.repeat(40);

/** The digest the Board adapter gives a spec's markdown. */
export const digestOf = (markdown: string): string => createHash('sha256').update(markdown).digest('hex');

export const facts = (over: Partial<TaskFacts> = {}): TaskFacts => ({
  task: 'F12',
  project: 'unfiled',
  stage: 'work',
  kind: 'make',
  size: 'small',
  risk: 'low',
  reviewTags: [],
  performance: undefined,
  specMarkdown: SPEC,
  specDigest: digestOf(over.specMarkdown ?? SPEC),
  specApproved: true,
  deadlineMs: undefined,
  prUrl: 'https://github.com/o/r/pull/9',
  holder: 'fy-lead',
  ...over,
});
