import { describe, expect, test } from 'bun:test';
import {
  approvalInputOf,
  boundStatedIn,
  specBound,
  specIntent,
  specPhaseFacts,
  specTemplate,
  type ApprovalFacts,
  whoApproves,
} from '../../../contract/index.ts';

const facts = (over: Partial<ApprovalFacts> = {}): ApprovalFacts => ({
  kind: 'make',
  subject: 'spec',
  idea: 'agent',
  autonomy: 'own',
  riskTags: [],
  crossedBound: false,
  mitigation: false,
  ...over,
});

describe('approvalInputOf: derived from the spec text', () => {
  test('act steps: a step that says no undo is a point of no return', () => {
    const md =
      '## Goal\n\nmigrate\n\n## Steps\n\n1. copy the table\n   - undo: drop the copy\n2. drop the old table (no undo)\n';
    expect(approvalInputOf(facts({ kind: 'act' }), md).steps).toEqual([{ undo: true }, { undo: false }]);
  });
  test('a no-undo detail line under a step makes THAT step a point of no return', () => {
    const md = '## Steps\n\n1. delete the bucket\n   - undo: no undo\n2. copy it back\n   - undo: delete the copy\n';
    expect(approvalInputOf(facts({ kind: 'act' }), md).steps).toEqual([{ undo: false }, { undo: true }]);
  });
  test('a step with NO undo clause at all counts as no undo (the direction that asks the owner)', () => {
    const md = '## Steps\n\n1. Drop the prod table\n2. Rebuild the index\n   - check: it is fast\n\nundo: none\n';
    expect(approvalInputOf(facts({ kind: 'act' }), md).steps).toEqual([
      { undo: false },
      { undo: false },
      { undo: false },
    ]);
  });
  test('"undo: none" and "irreversible" read as no undo, a rollback or revert reads as an undo', () => {
    const steps = (text: string) => approvalInputOf(facts({ kind: 'act' }), `## Steps\n\n${text}\n`).steps;
    expect(steps('1. send the mail; undo: none')).toEqual([{ undo: false }]);
    expect(steps('1. wipe the disk (irreversible); undo: restore')).toEqual([{ undo: false }]);
    expect(steps('1. flip the flag; rollback: flip it back')).toEqual([{ undo: true }]);
    expect(steps('1. rename it; revert with git')).toEqual([{ undo: true }]);
  });
  test('a nested item belongs to the step above it', () => {
    const md = '## Steps\n\n1. migrate\n   - undo: restore the dump\n   - check: row counts match\n2. announce it\n';
    expect(approvalInputOf(facts({ kind: 'act' }), md).steps).toEqual([{ undo: true }, { undo: false }]);
  });
  test('an act spec whose Steps hold only a paragraph has one step with no undo; a spec with no steps section has none', () => {
    expect(approvalInputOf(facts({ kind: 'act' }), '## Steps\n\nrun the migration by hand\n').steps).toEqual([
      { undo: false },
    ]);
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
  test('a (new) decision written as a paragraph, or anywhere in a row, comes to the owner', () => {
    const decisions = (text: string) => approvalInputOf(facts(), `## Decisions\n\n${text}\n`).decisions;
    expect(decisions('We will use Redis for the queue (new).')).toEqual(['new']);
    expect(decisions('We keep sqlite (owner).')).toEqual(['owner']);
    expect(decisions('- Use Redis (new) because it is fast, as the lead sees it [lead]')).toEqual(['new']);
    expect(decisions('- keep sqlite [lead]\n   - (new) also add a cache')).toEqual(['new']);
    // An ambiguous form (a paragraph with no mark, a row with none) asks.
    expect(decisions('We need a queue.')).toEqual(['new']);
    expect(decisions('- keep sqlite [lead]\n\nand a queue')).toEqual(['lead', 'new']);
  });
  test('a Bound is words that are not none: a list or labelled lines reading None is no bound', () => {
    const bound = (text: string) =>
      approvalInputOf(facts({ kind: 'find-out' }), `## Question\n\nq\n\n## Bound\n\n${text}\n`).boundStated;
    expect(bound('- None')).toBe(false);
    expect(bound('- none\n- n/a')).toBe(false);
    expect(bound('time: none\nmoney: none\nrounds: none')).toBe(false);
    expect(bound('* **Time:** none')).toBe(false);
    expect(bound('1. unbounded')).toBe(false);
    expect(bound('- time: none\n- rounds: 3')).toBe(true);
    expect(bound('- 2 hours')).toBe(true);
    expect(bound('Two rounds at most.')).toBe(true);
    expect(specBound('## Bound\n\n- 2 hours\n')).toBe('- 2 hours');
    expect(specBound('## Goal\n\nx\n')).toBeUndefined();
    expect(boundStatedIn('## Goal\n\nx\n')).toBe(false);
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
  test('the mitigation fact is carried', () => {
    expect(approvalInputOf(facts({ mitigation: true }), '').mitigation).toBe(true);
    expect(approvalInputOf(facts(), '').mitigation).toBe(false);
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
  test('a heading shown in a code block or a comment is no section: the intent is the real first one, or the first with words', () => {
    const fenced = '```md\n## Example\nnot the intent\n```\n\n## Goal\n\nShip the badge.\n\n## Done when\n\n- G1\n';
    expect(specIntent(fenced)).toBe('Ship the badge.');
    expect(specIntent('<!--\n## Hidden\nno\n-->\n## Goal\n\nShip it.\n')).toBe('Ship it.');
    // A heading with nothing under it is passed over, so the owner is never shown an empty intent for a spec that has words.
    expect(specIntent('## Intent\n\n## Goal\n\nShip it.\n')).toBe('Ship it.');
  });
});

describe('r6: a spec that does not say, asks (an unresolved undo, a new decision, an unstated bound)', () => {
  const who = (over: Partial<ApprovalFacts>, markdown: string) =>
    whoApproves(approvalInputOf(facts({ idea: 'agent', autonomy: 'own', ...over }), markdown)).approver;
  const steps = (text: string) => approvalInputOf(facts({ kind: 'act' }), `## Steps\n\n${text}\n`).steps;

  test('an undo clause must be actionable: TBD, n/a, unknown, "?" and empty are no undo', () => {
    for (const clause of [
      'Undo: TBD.',
      'undo: n/a',
      'Undo: unknown',
      'undo: ?',
      'undo:',
      'Rollback: to be decided',
      'Undo: **TBD**',
    ])
      expect(steps(`1. delete the cache; ${clause}`)).toEqual([{ undo: false }]);
    expect(steps('1. delete the cache; undo: restore it from last night’s backup.')).toEqual([{ undo: true }]);
    expect(steps('1. delete the cache\n   - Undo: TBD.\n   - Rollback: git revert the commit')).toEqual([
      { undo: false },
    ]);
    expect(who({ kind: 'act' }, '## Goal\n\nx\n\n## Steps\n\n1. delete the prod cache\n   - Undo: TBD.\n')).toBe(
      'owner',
    );
  });

  test('an explicit (new) mark wins before any no-decision sentinel, and a sentinel is a whole sentence only', () => {
    const decisions = (text: string) => approvalInputOf(facts(), `## Decisions\n\n${text}\n`).decisions;
    expect(decisions('- None of the proposed templates cover badges. Add another template (new).')).toEqual(['new']);
    expect(decisions('- None (new)')).toEqual(['new']);
    expect(decisions('None of the proposed templates cover badges.')).toEqual(['new']);
    expect(decisions('- None')).toEqual([]);
    expect(decisions('- No decisions needed.')).toEqual([]);
    expect(decisions('- n/a\n- Use the shared Button (rule)')).toEqual(['rule']);
    expect(
      who({}, '## Goal\n\nx\n\n## Decisions\n\n- None of the templates cover badges. Add another template (new).\n'),
    ).toBe('owner');
  });

  test('a discovery bound must be a real limit: a time, a count, a cost or a named stopping event, not "until we know"', () => {
    for (const vague of [
      'Until we know the answer.',
      'as needed',
      'open-ended',
      'Time: unknown',
      'when done',
      'whatever it takes',
    ])
      expect(boundStatedIn(`## Bound\n\n${vague}\n`)).toBe(false);
    for (const real of [
      '- time: two hours',
      '- 3 attempts',
      '- cost: $5',
      'Until the report is written.',
      '- stop once the owner says so',
    ])
      expect(boundStatedIn(`## Bound\n\n${real}\n`)).toBe(true);
    expect(who({ kind: 'find-out' }, '## Goal\n\nx\n\n## Bound\n\nUntil we know the answer.\n')).toBe('lead');
    expect(who({ kind: 'find-out' }, '## Goal\n\nx\n\n## Bound\n\nTwo hours of reading, no code.\n')).toBe('none');
  });

  test('E3\'f: an explicit duration is a bound however it is spelled, and a cap beside "until we know" still caps', () => {
    for (const real of [
      'Fifteen minutes of reading.',
      'At most 5 minutes or until we know the answer, whichever comes first.',
      'Up to two hours, then report.',
      'Twenty-five rounds.',
      'No more than 20 files.',
    ])
      expect(boundStatedIn(`## Bound\n\n${real}\n`)).toBe(true);
    // with no cap word an explicit time beside a vague alternative is not a limit: either may end it
    for (const vague of ['5 minutes or as long as needed', 'As long as needed', 'a few days, unknown'])
      expect(boundStatedIn(`## Bound\n\n${vague}\n`)).toBe(false);
    expect(who({ kind: 'find-out' }, '## Goal\n\nx\n\n## Bound\n\nFifteen minutes of reading.\n')).toBe('none');
  });

  const bound = (text: string): string => `## Goal\n\nx\n\n## Bound\n\n${text}\n`;

  test("E3'f round 1: a cap the text takes back is no bound, and a firm cap beside an open alternative still is", () => {
    const denied = 'We cannot finish within 5 minutes, so run as long as needed.';
    expect(boundStatedIn(bound(denied))).toBe(false);
    expect(who({ kind: 'find-out' }, bound(denied))).toBe('lead');
    const firm = 'Fifteen minutes or until we know the answer, whichever comes first.';
    expect(boundStatedIn(bound(firm))).toBe(true);
    expect(who({ kind: 'find-out' }, bound(firm))).toBe('none');
  });

  test("E3'f round 1: the negation table: denied, guessed, substep-only and ambiguous caps are unbounded", () => {
    for (const unbounded of [
      "We can't stop within 5 minutes.",
      'Not within 5 minutes.',
      'We never stop at 20 files.',
      'We will not finish in two hours.',
      'Maybe 5 minutes, may be extended.',
      'Five minutes unless it runs on.',
      'Perhaps two hours.',
      'Step one takes at most 5 minutes. Then run as long as needed.',
      '5 minutes or until we know the answer.',
      'Up to 5 minutes. We might extend it.',
    ])
      expect([unbounded, boundStatedIn(bound(unbounded))]).toEqual([unbounded, false]);
  });

  test("E3'f round 1: the bounded table: caps said by denial, or beside an open alternative with a sooner-wins word", () => {
    for (const bounded of [
      'Do not exceed 20 minutes.',
      'Must not run longer than two hours.',
      'We never go over 3 rounds.',
      'No more than 20 files; stop when the report is written.',
      '3 rounds or until we know, whichever is sooner.',
      'At most 5 minutes or until we know the answer, whichever comes first.',
      '- Time: at most 20 minutes\n- Money: none',
    ])
      expect([bounded, boundStatedIn(bound(bounded))]).toEqual([bounded, true]);
  });

  test("E3'f round 2: the whole Bound section is read, so where a line breaks never changes the answer", () => {
    const sentences = ['Step one takes at most 5 minutes.', 'Then run as long as needed.'] as const;
    for (const joiner of [' ', '\n', '\n\n'])
      expect([joiner, boundStatedIn(bound(sentences.join(joiner)))]).toEqual([joiner, false]);
    expect(who({ kind: 'find-out' }, bound(sentences.join('\n')))).toBe('lead');
    expect(who({ kind: 'find-out' }, bound(sentences.join(' ')))).toBe('lead');
    for (const open of [
      'At most 5 minutes.\nOr longer if needed.',
      '- At most 5 minutes\n- or longer if needed',
      'Up to 2 hours,\nthen continue until we know the answer.',
    ])
      expect([open, boundStatedIn(bound(open))]).toEqual([open, false]);
  });

  test("E3'f round 2: separate dimensions stay separate, and a decimal point does not end a sentence", () => {
    for (const bounded of [
      'Time: 20 minutes\nMoney: none',
      '- Time: 20 minutes\n- Money: none',
      '- Time: at most 20 minutes\n- Money: as needed',
      'At most 1.5 hours or until we know the answer, whichever comes first.',
      'At most 1.5 hours or\nuntil we know the answer, whichever comes first.',
    ])
      expect([bounded, boundStatedIn(bound(bounded))]).toEqual([bounded, true]);
    expect(boundStatedIn(bound('Time: none\nMoney: none'))).toBe(false);
  });
});
