import { describe, expect, test } from 'bun:test';
import {
  approvalInputOf,
  specTemplate,
  validateSpec,
  whoApproves,
  type ApprovalFacts,
} from '../../../contract/index.ts';
import { ACT_NOT_STRICT_SENTENCE } from '../../../contract/work/act-form.ts';
import { boardTask } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
const STRICT =
  '1. Publish the announcement.\n   Check: the copy is visible.\n   Undo: delete the announcement.\n2. Email the list.\n   Undo: send a correction.';

/** A low-risk agent act on an `own` topic: the case routine autonomy would approve. */
const writeAct = async (steps: string) => {
  const task = boardTask({
    id: 'F12',
    askedBy: 'agent',
    ask: { text: 'Publish the notice', source: 'session:lead' },
    work: {
      kind: 'act',
      stage: 'spec',
      triage: triage({ kind: 'act', size: 'tiny' }),
      topic: { id: 'A7', ferret: 'lead' },
    },
  });
  const { spec } = workWorld([task], { topics: { A7: { autonomy: 'own', pinned: [] } } });
  return spec.write('F12', { markdown: `## Goal\n\nPublish the announcement.\n\n## Steps\n\n${steps}\n` }, LEAD);
};

describe('an act is reversible only in the strict Undo form (the e2e review, blocker 5)', () => {
  test.each([
    [
      'a fenced step that says it cannot be undone',
      '~~~text\n1. Publish the announcement.\n   Check: the public copy is visible.\n   No undo.\n~~~',
    ],
    [
      'a rollback policy named in a check, no Undo line',
      '1. Publish the announcement. Check: the public copy contains the rollback policy.',
    ],
    [
      'a step missing its Undo line (the second)',
      '1. Publish it.\n   Undo: delete it.\n2. Email the list.\n   Check: it was sent.',
    ],
    ['an inline undo on the step line', '1. Publish it; undo: delete it.'],
    ['a placeholder Undo', '1. Publish it.\n   Undo: TBD'],
    ['an empty Undo', '1. Publish it.\n   Undo:'],
    ['two Check lines', '1. Publish it.\n   Check: a.\n   Check: b.\n   Undo: delete it.'],
    ['two Undo lines', '1. Publish it.\n   Undo: delete it.\n   Undo: apologise.'],
    [
      'a step that says it cannot be undone beside its Undo line',
      '1. Publish it (this cannot be undone).\n   Undo: delete it.',
    ],
    ['prose before the steps', 'Do these in order.\n1. Publish it.\n   Undo: delete it.'],
    ['an unlabelled detail line', '1. Publish it.\n   then wait.\n   Undo: delete it.'],
    ['a bullet instead of a number', '- Publish it.\n  Undo: delete it.'],
    ['an Undo that says not applicable (the e2e review, round 1)', '1. Move the marker.\n   Undo: not applicable.'],
    ['an Undo that is only a dash', '1. Move the marker.\n   Undo: —'],
    ['an Undo written N.A.', '1. Move the marker.\n   Undo: N.A.'],
    [
      'steps written as an indented code block (the e2e review, round 1)',
      '    1. Move the marker.\n       Undo: Move the marker back.',
    ],
    [
      'an Undo indented four columns past its step after a blank line (a code block)',
      '1. Move the marker.\n\n          Undo: Move the marker back.',
    ],
    ['an Undo outside its step after a blank line', '1. Move the marker.\n\nUndo: Move the marker back.'],
    [
      'a step and its Undo split by another heading (the e2e review, round 1)',
      '1. Move the marker.\n\n## Abort if\n\nThe marker is locked.\n\n## Steps\n\n   Undo: Move the marker back.',
    ],
    [
      'a second Steps section that is itself in the strict form',
      '1. Move the marker.\n   Undo: Move the marker back.\n\n## Steps\n\n1. Send the mail.\n   Undo: send a correction.',
    ],
  ])('%s asks the owner even on an own topic', async (_name, steps) => {
    const response = await writeAct(steps);
    expect(response.approval.state).toBe('waiting-owner');
    expect(response.approval.reasons.map(reason => reason.text)).toContain(ACT_NOT_STRICT_SENTENCE);
  });

  test('a strict two-step act with Undo lines on an own, low-risk topic is approved', async () => {
    const response = await writeAct(STRICT);
    expect(response.approval).toMatchObject({ state: 'approved', approver: 'none' });
  });

  test.each([
    ['a loose list: a blank line, then the Undo under its step', '1. Publish it.\n\n   Undo: delete it.'],
    ['a step indented one space', ' 1. Publish it.\n    Undo: delete it.'],
    ['a step numbered with a bracket', '1) Publish it.\n   Undo: delete it.'],
  ])('%s is still strict and approved', async (_name, steps) => {
    const response = await writeAct(steps);
    expect(response.approval).toMatchObject({ state: 'approved', approver: 'none' });
  });

  test('the template example is in the strict form and reads as reversible', () => {
    const example = /Example:\n([\s\S]*?)\s*-->/u.exec(specTemplate('act', 'minimal'))?.[1] ?? '';
    expect(example).toContain('Undo:');
    const facts: ApprovalFacts = {
      kind: 'act',
      subject: 'spec',
      idea: 'agent',
      autonomy: 'own',
      riskTags: [],
      crossedBound: false,
      mitigation: false,
    };
    const input = approvalInputOf(facts, `## Steps\n\n${example}\n`);
    expect(input.steps).toEqual([{ undo: true }, { undo: true }]);
    expect(whoApproves(input).approver).toBe('none');
  });

  test('the validator and the approval reader read ONE scan: fenced steps fill Steps and still ask the owner', () => {
    const md = '## Goal\n\nx\n\n## Steps\n\n```\n1. do it\n   Undo: undo it\n```\n';
    expect(validateSpec('act', 'minimal', md)).toEqual([]);
    const facts: ApprovalFacts = {
      kind: 'act',
      subject: 'spec',
      idea: 'agent',
      autonomy: 'own',
      riskTags: [],
      crossedBound: false,
      mitigation: false,
    };
    expect(approvalInputOf(facts, md).steps).toEqual([{ undo: false }]);
  });

  test('a comment beside a step, a missing section and an empty section all ask', () => {
    const facts: ApprovalFacts = {
      kind: 'act',
      subject: 'spec',
      idea: 'agent',
      autonomy: 'own',
      riskTags: [],
      crossedBound: false,
      mitigation: false,
    };
    const steps = (md: string) => approvalInputOf(facts, md).steps;
    expect(steps('## Steps\n\n1. Publish it. <!-- Undo: delete it -->\n   Undo: delete it.\n')).toContainEqual({
      undo: false,
    });
    expect(steps('## Goal\n\nx\n')).toEqual([{ undo: false }]);
    expect(steps('## Steps\n\n<!-- later -->\n')).toEqual([{ undo: false }]);
  });
});
