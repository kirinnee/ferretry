import { describe, test } from 'bun:test';
import should from 'should';
import { type BriefFacts, buildBrief } from '../../../daemon/runner/brief.ts';

const facts: BriefFacts = {
  bin: 'fy',
  loopId: 'L12',
  title: 'Review rounds',
  goal: 'Each PR reaches READY',
  brief: 'Review the PR named in the trigger.',
  runId: 'L12:r7',
  triggerKey: 'pr:2871',
  round: 3,
  maxRounds: 5,
  minutes: 15,
  usd: 3,
  lastReport: 'fixed the lint; tests still red',
  stopRule: 'the round limit',
};

describe('buildBrief', () => {
  test('the header names the run, the trigger, the budget, the stop rule and the one way to finish; the loop brief follows', () => {
    const text = buildBrief(facts);
    for (const part of [
      '# Loop run L12:r7 — Review rounds',
      'Goal of the loop L12: Each PR reaches READY',
      'Trigger: pr:2871, round 3 of at most 5.',
      'Budget: 15 minutes and $3 for this run',
      'Stop rule: the round limit.',
      'The last run on this trigger reported:\nfixed the lint; tests still red',
      '`fy loop report --outcome changed|nothing|blocked|needs-owner|done "<at most 4 KiB>"`',
      'Only this run may report, once, while it runs.',
    ])
      should(text).containEql(part);
    should(text.endsWith('Review the PR named in the trigger.')).equal(true);
  });

  test('a first round says there is no earlier report', () => {
    should(buildBrief({ ...facts, lastReport: null, round: 1 })).containEql(
      'The last run on this trigger left no report.',
    );
  });
});
