import { describe, expect, test } from 'bun:test';
import {
  approvalInputOf,
  specIntent,
  specPhaseFacts,
  specTemplate,
  type ApprovalFacts,
} from '../../../contract/index.ts';

const facts = (over: Partial<ApprovalFacts> = {}): ApprovalFacts => ({
  kind: 'make',
  subject: 'spec',
  idea: 'agent',
  autonomy: 'own',
  riskTags: [],
  crossedBound: false,
  ...over,
});

describe('approvalInputOf: derived from the spec text', () => {
  test('act steps: a step that says no undo is a point of no return', () => {
    const md =
      '## Goal\n\nmigrate\n\n## Steps\n\n1. copy the table\n   - undo: drop the copy\n2. drop the old table (no undo)\n';
    expect(approvalInputOf(facts({ kind: 'act' }), md).steps).toEqual([{ undo: true }, { undo: false }]);
  });
  test('a no-undo detail line under a step is found too', () => {
    const md = '## Steps\n\n1. delete the bucket\n   - undo: no undo\n';
    expect(approvalInputOf(facts({ kind: 'act' }), md).steps).toEqual([{ undo: true }, { undo: false }]);
  });
  test('a spec with no steps section has no steps; a non-act has none read', () => {
    expect(approvalInputOf(facts({ kind: 'act' }), '## Goal\n\nx\n').steps).toEqual([]);
    expect(approvalInputOf(facts(), '## Steps\n\n1. a (no undo)\n').steps).toEqual([]);
  });
  test('prose in Steps that says no undo counts', () => {
    expect(approvalInputOf(facts({ kind: 'act' }), '## Steps\n\nthere is no undo for this\n').steps).toEqual([
      { undo: false },
    ]);
  });
  test('decisions: marks are read, an unmarked one is new', () => {
    const md =
      '## Decisions\n\n- use sqlite: owner\n- name it spec-service (rule)\n- retry thrice [lead]\n- pick a queue — new\n- something else\n';
    expect(approvalInputOf(facts(), md).decisions).toEqual(['owner', 'rule', 'lead', 'new', 'new']);
    expect(approvalInputOf(facts(), '## Goal\n\nx\n').decisions).toEqual([]);
  });
  test('the bound is stated only for a find-out with words that are not none', () => {
    const md = (bound: string) => `## Question\n\nq\n\n## Bound\n\n${bound}\n`;
    const input = (kind: 'find-out' | 'make', bound: string) => approvalInputOf(facts({ kind }), md(bound));
    expect(input('find-out', '2 hours, 3 rounds').boundStated).toBe(true);
    expect(input('find-out', 'None').boundStated).toBe(false);
    expect(input('find-out', '').boundStated).toBe(false);
    expect(input('make', '2 hours').boundStated).toBe(false);
    expect(approvalInputOf(facts({ kind: 'find-out' }), '## Question\n\nq\n').boundStated).toBe(false);
  });
  test('the facts the service knows are carried, the caller adds nothing', () => {
    const input = approvalInputOf(
      facts({ idea: 'mix', autonomy: 'ask', riskTags: ['data'], crossedBound: true, subject: 'plan' }),
      '',
    );
    expect(input).toMatchObject({
      idea: 'mix',
      autonomy: 'ask',
      riskTags: ['data'],
      crossedBound: true,
      subject: 'plan',
    });
  });
  test('a fresh template reads as no marks and no steps', () => {
    expect(approvalInputOf(facts(), specTemplate('make')).decisions).toEqual([]);
  });
});

describe('specPhaseFacts and specIntent', () => {
  test('a Plans section means the spec splits; a Proven check other than none is a proof check (make only)', () => {
    expect(specPhaseFacts('make', '## Plans\n\n- a\n- b\n\n## Proven check\n\nrun the chaos suite\n')).toEqual({
      splits: true,
      hasProvenCheck: true,
    });
    expect(specPhaseFacts('make', '## Proven check\n\nnone\n')).toEqual({ splits: false, hasProvenCheck: false });
    expect(specPhaseFacts('make', '## Goal\n\nx\n')).toEqual({ splits: false, hasProvenCheck: false });
    expect(specPhaseFacts('act', '## Proven check\n\nchaos\n').hasProvenCheck).toBe(false);
  });
  test('the intent is the first section, cut when long', () => {
    expect(specIntent('# Make spec\n\n## Goal\n\nShip it.\n\n## Done when\n\n- G1\n')).toBe('Ship it.');
    const long = specIntent(`## Goal\n\n${'word '.repeat(300)}\n`, 50);
    expect(long.length).toBe(50);
    expect(long.endsWith('…')).toBe(true);
    expect(specIntent('no headings')).toBe('');
  });
});
