/**
 * HOLISTIC PROBE (3492): fix 10 counts "builtcheck" PER LINE. A setext heading may span two lines, and inside a list item its
 * underline sits 4+ spaces in, which MARKUP (0-3 spaces) does not see. micromark renders a second <h2>Built check</h2> with a
 * smoke test under it; asksMergedGreen still says true and githubMoved builds the task.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { type PrLink, type Task, type WorkBlock, workSpecOf } from '../../../contract/index.ts';
import type { Waiting } from '../../../daemon/lib/work/dependencies.ts';
import { asksMergedGreen, githubMoved } from '../../../daemon/lib/work/github-moves.ts';
import { NOW } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const HEAD = 'c'.repeat(40);
const pr = (): PrLink => ({
  url: 'https://github.com/o/r/pull/1',
  number: 1,
  repo: 'o/r',
  state: 'merged',
  draft: false,
  checks: 'passing',
  checksRevision: HEAD,
  mergedAt: NOW,
  mergeSha: 'a'.repeat(40),
  releasedIn: null,
  polledAt: NOW,
});
const makeTask = (spec: string): Task => {
  const base = workTask(
    {
      kind: 'make',
      stage: 'work',
      triage: triage(),
      spec: workSpecOf({ version: 1, markdown: spec }),
    } as Partial<WorkBlock>,
    {},
  );
  return { ...base, links: { ...base.links, prs: [pr()] } };
};
const moved = async (task: Task, waiting: readonly Waiting[] = []) =>
  await githubMoved(
    task,
    { task: null, nudges: [] },
    { now: NOW, actor: { kind: 'daemon' } as const },
    async () => waiting,
  );
const base = (notes: readonly string[]) =>
  [
    '## Goal',
    'Ship it.',
    '## Done when',
    '- G1: tests pass',
    '## Approach',
    'Do it.',
    '## Decisions',
    '- none (rule)',
    '## Not doing',
    'Nothing.',
    '## Risk',
    'Low.',
    '## Built check',
    'merged green',
    '',
    '## Notes',
    ...notes,
  ].join('\n');
const CASES = [
  ['bullet setext heading over two lines', base(['- Built', '  check', '    ---', '  Run the staging smoke test.'])],
  [
    'ordered setext heading over two lines',
    base(['1.  Built', '    check', '    ----', '    Run the staging smoke test.']),
  ],
] as const;
describe('holistic probe: Built check heading split over two lines', () => {
  it.each(CASES)('%s', async (_name, md) => {
    // The rendered page shows a second <h2>Built check</h2> with a smoke test under it, so the build is left to a person.
    should(asksMergedGreen(md)).equal(false);
    should((await moved(makeTask(md))).task).equal(null);
  });
});
