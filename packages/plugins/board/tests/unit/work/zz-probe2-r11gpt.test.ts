/** r11 gpt probe 2: a stored-size spec (< MAX_WORK_SPEC_BYTES) of nested quotes makes asksMergedGreen / githubMoved THROW (stack overflow); one of emphasis markers costs seconds. Both must answer 'leave it to a person' quickly. */
import { describe, it } from 'bun:test';
import should from 'should';
import { type PrLink, type Task, type WorkBlock, workSpecOf } from '../../../contract/index.ts';
import { githubMoved } from '../../../daemon/lib/work/github-moves.ts';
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
const moved = async (task: Task) =>
  await githubMoved(task, { task: null, nudges: [] }, { now: NOW, actor: { kind: 'daemon' } as const }, async () => []);
import { MAX_WORK_SPEC_BYTES, specBytes, validateSpec } from '../../../contract/index.ts';
const spec = (notes: string) =>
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
    notes,
  ].join('\n');
describe('r11 probe: totality and cost of asksMergedGreen on a stored-size spec', () => {
  it('nested quotes: githubMoved answers (no throw)', async () => {
    const md = spec(`${'> '.repeat(15_000)}x`);
    should(specBytes(md) <= MAX_WORK_SPEC_BYTES).be.true();
    should(validateSpec('make', 'standard', md)).eql([]);
    should((await moved(makeTask(md))).task).equal(null);
  });
  it('emphasis markers: githubMoved answers (the time bound is in tests/perf/work/github-moves.perf.test.ts)', async () => {
    const md = spec('*a'.repeat(15_000));
    should(specBytes(md) <= MAX_WORK_SPEC_BYTES).be.true();
    should((await moved(makeTask(md))).task).equal(null);
  });
});
