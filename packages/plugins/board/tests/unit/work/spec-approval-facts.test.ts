import { describe, expect, test } from 'bun:test';
import {
  approvalInputOf,
  boundMoved,
  boundStatedIn,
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
    // the loose `undo: none` line is not under a step: the strict reader cannot place it, which adds one more step with no undo
    expect(approvalInputOf(facts({ kind: 'act' }), md).steps).toEqual([
      { undo: false },
      { undo: false },
      { undo: false },
    ]);
  });
  test('"undo: none" and "irreversible" read as no undo; only an `Undo:` line reads as an undo (a bare rollback or revert does not)', () => {
    const steps = (text: string) => approvalInputOf(facts({ kind: 'act' }), `## Steps\n\n${text}\n`).steps;
    expect(steps('1. send the mail; undo: none')).toEqual([{ undo: false }]);
    expect(steps('1. wipe the disk (irreversible); undo: restore')).toEqual([{ undo: false }]);
    expect(steps('1. flip the flag; rollback: flip it back')).toEqual([{ undo: false }]);
    expect(steps('1. flip the flag; undo: flip it back')).toEqual([{ undo: false }]);
    expect(steps('1. flip the flag\n   Undo: flip it back')).toEqual([{ undo: true }]);
    expect(steps('1. rename it; revert with git')).toEqual([{ undo: false }]);
  });
  test('a nested item belongs to the step above it', () => {
    const md = '## Steps\n\n1. migrate\n   - undo: restore the dump\n   - check: row counts match\n2. announce it\n';
    expect(approvalInputOf(facts({ kind: 'act' }), md).steps).toEqual([{ undo: true }, { undo: false }]);
  });
  test('an act spec whose Steps hold only a paragraph has one step with no undo; a spec with no steps section has none', () => {
    expect(approvalInputOf(facts({ kind: 'act' }), '## Steps\n\nrun the migration by hand\n').steps).toEqual([
      { undo: false },
    ]);
    expect(approvalInputOf(facts({ kind: 'act' }), '## Goal\n\nx\n').steps).toEqual([{ undo: false }]);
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
  test('a Bound is bounded only in the strict Time: form: a list, prose or lines reading None are not', () => {
    const bound = (text: string) =>
      approvalInputOf(facts({ kind: 'find-out' }), `## Question\n\nq\n\n## Bound\n\n${text}\n`).boundStated;
    expect(bound('- None')).toBe(false);
    expect(bound('- none\n- n/a')).toBe(false);
    expect(bound('time: none\nmoney: none\nrounds: none')).toBe(false);
    expect(bound('* **Time:** none')).toBe(false);
    expect(bound('1. unbounded')).toBe(false);
    expect(bound('- time: none\n- rounds: 3')).toBe(false);
    expect(bound('- 2 hours')).toBe(false);
    expect(bound('Two rounds at most.')).toBe(false);
    expect(bound('Time: 2 hours')).toBe(true);
    expect(boundStatedIn('## Goal\n\nx\n')).toBe(false);
  });
  test('the bound is stated only for a find-out with a Time: line', () => {
    const md = (bound: string) => `## Question\n\nq\n\n## Bound\n\n${bound}\n`;
    const input = (kind: 'find-out' | 'make', bound: string) => approvalInputOf(facts({ kind }), md(bound));
    expect(input('find-out', 'Time: 2 hours\nMoney: none').boundStated).toBe(true);
    expect(input('find-out', '2 hours, 3 rounds').boundStated).toBe(false);
    expect(input('find-out', 'None').boundStated).toBe(false);
    expect(input('find-out', '').boundStated).toBe(false);
    expect(input('make', 'Time: 2 hours').boundStated).toBe(false);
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
    expect(steps('1. delete the cache\n   Undo: restore it from last night’s backup.')).toEqual([{ undo: true }]);
    expect(steps('1. delete the cache\n   - Undo: TBD.')).toEqual([{ undo: false }]);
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

  const bound = (text: string): string => `## Goal\n\nx\n\n## Bound\n\n${text}\n`;
  const find = (text: string) => who({ kind: 'find-out' }, bound(text));

  test('the strict Bound form is bounded: Time alone, Time + Money: none, Time + Money: an amount', () => {
    for (const strict of [
      'Time: 20 minutes',
      'Time: 1 hour',
      'Time: 1.5 hours',
      'Time: 20 minutes\nMoney: none',
      'Time: 20 minutes\nMoney: 5 USD',
      'Time: 2 hours\nMoney: $5',
      'Money: none\nTime: 20 minutes',
      // blank lines are allowed
      '\nTime: 20 minutes\n\nMoney: none\n\n',
    ])
      expect([strict, boundStatedIn(bound(strict)), find(strict)]).toEqual([strict, true, 'none']);
  });

  test('the accepted spellings: label case, spaces around the colon and the line, unit case; nothing else', () => {
    for (const accepted of [
      'time: 20 minutes',
      'TIME: 20 MINUTES',
      'Time:20 minutes',
      'Time :  20 minutes',
      '  Time: 20 minutes  ',
      '\tTime:\t20\tminutes',
      'Time: 20minutes',
      'Time: 20 minutes\nmoney: NONE',
      'Time: 20 minutes\nMONEY : 5 usd',
      'Time: 20 minutes\nMoney: €5',
    ])
      expect([accepted, boundStatedIn(bound(accepted))]).toEqual([accepted, true]);
    for (const refused of [
      '- Time: 20 minutes',
      '* Time: 20 minutes',
      '1. Time: 20 minutes',
      '**Time:** 20 minutes',
      '`Time: 20 minutes`',
      'Time = 20 minutes',
      'Time - 20 minutes',
      'Time: 20 min',
      'Time: 20 mins',
      'Time: 20 hrs',
      'Time: 20 days',
      'Time: 20 seconds',
      'Time: 1,5 hours',
      'Time: 1e3 minutes',
      'Time: twenty minutes',
      'Time: 0 minutes',
      'Time: -5 minutes',
      'Time: 20',
      'Time: minutes',
      'Time:',
      'Time: 20 minutes.',
      'Time: 20 minutes at most',
      'Time: at most 20 minutes',
      'Time: 20 minutes\nMoney: 5',
      'Time: 20 minutes\nMoney: 5 dollars',
      'Time: 20 minutes\nMoney: as needed',
      'Time: 20 minutes\nMoney:',
      'Time: 20 minutes\nRounds: 3',
      'Money: none',
      'Money: 5 USD',
      '',
    ])
      expect([refused, boundStatedIn(bound(refused)), find(refused)]).toEqual([refused, false, 'lead']);
  });

  test('a section that is not nothing but labelled lines is not bounded: prose, a code block, a second line of a label', () => {
    for (const unbounded of [
      'Time: 20 minutes\nTime: 30 minutes',
      'Time: 20 minutes\nTime: unbounded',
      'Time: 20 minutes\nTIME: 20 minutes',
      'Time: 20 minutes\nMoney: none\nMoney: 5 USD',
      'Time: 20 minutes\nMoney: none\nThen run as long as needed.',
      'Time: 20 minutes\nunbounded',
      'Time: 20 minutes\nno limit',
      'As long as needed.\nTime: 20 minutes',
      'Time: 20 minutes\n```\nMoney: none\n```',
      '```\nTime: 20 minutes\n```',
      '~~~\nTime: 20 minutes\n~~~',
    ])
      expect([unbounded, boundStatedIn(bound(unbounded)), find(unbounded)]).toEqual([unbounded, false, 'lead']);
  });

  test('every round 1 to 3 probe wording is NOT bounded, however the words are laid out', () => {
    const sentences = ['Step one takes at most 5 minutes.', 'Then run as long as needed.'] as const;
    const probes = [
      // round 1
      'We cannot finish within 5 minutes, so run as long as needed.',
      'Fifteen minutes or until we know the answer, whichever comes first.',
      "We can't stop within 5 minutes.",
      'Not within 5 minutes.',
      'We never stop at 20 files.',
      'We will not finish in two hours.',
      'Maybe 5 minutes, may be extended.',
      'Five minutes unless it runs on.',
      'Perhaps two hours.',
      '5 minutes or until we know the answer.',
      'Up to 5 minutes. We might extend it.',
      'Do not exceed 20 minutes.',
      'Must not run longer than two hours.',
      'We never go over 3 rounds.',
      'No more than 20 files; stop when the report is written.',
      '3 rounds or until we know, whichever is sooner.',
      'At most 5 minutes or until we know the answer, whichever comes first.',
      '- Time: at most 20 minutes\n- Money: none',
      // vague and plain prose
      'Until we know the answer.',
      'as needed',
      'open-ended',
      'when done',
      'whatever it takes',
      'Two hours of reading, no code.',
      'Fifteen minutes of reading.',
      'Up to two hours, then report.',
      'Twenty-five rounds.',
      '2 hours, 3 rounds',
      '- 2 hours',
      '- time: two hours',
      '- 3 attempts',
      '- cost: $5',
      'Until the report is written.',
      '- stop once the owner says so',
      // round 2
      ...['\n', ' ', '\n\n'].map(joiner => sentences.join(joiner)),
      'At most 5 minutes.\nOr longer if needed.',
      '- At most 5 minutes\n- or longer if needed',
      'Up to 2 hours,\nthen continue until we know the answer.',
      'At most 1.5 hours or until we know the answer, whichever comes first.',
      'At most 1.5 hours or\nuntil we know the answer, whichever comes first.',
      // round 3
      'Step one takes at most 5 minutes, then run as long as needed.',
      'Step one takes at most 5 minutes,\nthen run as long as needed.',
      '- Step one takes at most 5 minutes.\n- Continue as long as needed.',
      'Time: 20 minutes\nMoney: none\nThen run as long as needed.',
      'Money: none\nTime: 20 minutes\nThen run as long as needed.',
      'Time: 20 minutes\nTime: unbounded',
    ];
    for (const probe of probes)
      expect([probe, boundStatedIn(bound(probe)), find(probe)]).toEqual([probe, false, 'lead']);
  });

  test('a fence on ANY line of the section is not bounded, even one opened after a comment (the scanner classifies it)', () => {
    const fence = '```';
    for (const probe of [
      `<!-- sample --> ${fence}text\nTime: 20 minutes`,
      `Time: 20 minutes\n<!-- sample --> ${fence}text`,
      `<!-- a --> <!-- b --> ${fence}\nTime: 20 minutes`,
      `<!--\nx\n--> ~~~\nTime: 20 minutes`,
      `<!-- c --> ${fence}text\nTime: 20 minutes\n${fence}`,
      `${fence}\nTime: 20 minutes\n${fence}`,
      `Time: 20 minutes\n${fence}\nMoney: none\n${fence}`,
    ])
      expect([probe, boundStatedIn(bound(probe)), find(probe)]).toEqual([probe, false, 'lead']);
  });

  test('boundMoved: a valid cap changed or lost is a crossing; no cap before is nothing to cross; the same cap spelled again is not', () => {
    const fence = '```';
    const old = bound('Time: 20 minutes');
    expect(boundMoved(old, bound('Time: 40 minutes'))).toBe(true);
    expect(boundMoved(old, bound('Time: 20 minutes\nMoney: 5 USD'))).toBe(true);
    expect(boundMoved(old, bound(`${fence}\nTime: 20 minutes\n${fence}`))).toBe(true);
    expect(boundMoved(old, bound(`<!-- sample --> ${fence}text\nTime: 20 minutes`))).toBe(true);
    expect(boundMoved(old, bound('Time: 20 minutes\nTime: 20 minutes'))).toBe(true);
    expect(boundMoved(old, bound('as long as needed'))).toBe(true);
    expect(boundMoved(old, '## Goal\n\nx\n')).toBe(true);
    expect(boundMoved(old, bound('time:20MINUTES\nMoney: none'))).toBe(false);
    expect(boundMoved(old, bound('Time: 1200 seconds'))).toBe(true);
    expect(boundMoved(bound('Time: 1 hour'), bound('Time: 60 minutes'))).toBe(false);
    expect(boundMoved(bound('Time: 1.5 hours'), bound('Time: 90 minutes'))).toBe(false);
    expect(boundMoved(bound('Time: 1 hour\nMoney: 5 USD'), bound('Time: 1 hour\nMoney: 5usd'))).toBe(false);
    // no cap before: nothing was bounded, so nothing is crossed
    expect(boundMoved(bound('as long as needed'), bound('Time: 40 minutes'))).toBe(false);
    expect(boundMoved(bound('as long as needed'), bound('no limit'))).toBe(false);
    expect(boundMoved('## Goal\n\nx\n', old)).toBe(false);
  });

  test('a section with no Time, or with "none" for the time, asks; a duplicate heading is one section and its lines add up', () => {
    expect(boundStatedIn(bound('Time: none\nMoney: none'))).toBe(false);
    expect(
      boundStatedIn('## Goal\n\nx\n\n## Bound\n\nTime: 5 minutes\n\n## Other\n\ny\n\n## Bound\n\nTime: 6 minutes\n'),
    ).toBe(false);
    expect(
      boundStatedIn('## Goal\n\nx\n\n## Bound\n\nTime: 5 minutes\n\n## Other\n\ny\n\n## Bound\n\nMoney: none\n'),
    ).toBe(true);
    // a line that is only a comment is no word (the template's own hint stays harmless); a comment beside words is not the strict form
    expect(boundStatedIn(bound('<!-- the most it may use -->\nTime: 5 minutes\nMoney: none'))).toBe(true);
    expect(boundStatedIn(bound('<!--\nthe most\n-->\nTime: 5 minutes'))).toBe(true);
    expect(boundStatedIn(bound('Time: 5 minutes <!-- agreed -->\nMoney: none'))).toBe(false);
    expect(boundStatedIn(bound('<!-- the most --> Time: 5 minutes'))).toBe(false);
    expect(boundStatedIn(bound('Time: 5 minutes\n<!-- start\nMoney: none -->\nMoney: none'))).toBe(true);
    expect(boundStatedIn(bound('Time: 5 minutes <!--\nMoney: none\n-->'))).toBe(false);
    expect(boundStatedIn(bound('Time: 5 minutes\r\nMoney: none\r\n'))).toBe(true);
  });

  test('the approval sentence tells the lead the section is not in the Time: … form', () => {
    const lead = whoApproves(approvalInputOf(facts({ kind: 'find-out' }), bound('Fifteen minutes of reading.')));
    expect(lead.reasons).toEqual([
      { code: 'discovery-no-bound', text: expect.stringContaining('not in the Time: … form') },
    ]);
    expect(lead.reasons[0]?.text).toContain('so it asks you');
    const none = whoApproves(approvalInputOf(facts({ kind: 'find-out' }), bound('Time: 15 minutes')));
    expect(none.reasons).toMatchObject([{ code: 'discovery-in-bound' }]);
  });

  test('the template hint shows the strict form with one example', () => {
    const template = specTemplate('find-out', 'minimal');
    expect(template).toContain('Time: <number> <minutes|hours>');
    expect(template).toContain('Example:\nTime: 20 minutes\nMoney: none');
    // the untouched template is not a bound: its hint is a comment
    expect(boundStatedIn(template)).toBe(false);
    // and a ferret that fills the example in under the heading is bounded
    expect(boundStatedIn(template.replace(/(## Bound\n\n<!--[\s\S]*?-->\n)/u, '$1Time: 20 minutes\n'))).toBe(true);
  });
});

describe('an act step is undoable only by its own `Undo:` line (train-16 fix: the e2e review blocker 5)', () => {
  const mitigation = facts({ kind: 'act', mitigation: true });
  const complete = (steps: string) => `## Goal\n\nstop the harm\n\n## Steps\n\n${steps}\n`;
  test('a fenced Steps block that says it cannot be undone asks the owner, even for an emergency mitigation', () => {
    const md = complete('```\n1. publish the announcement (this cannot be undone)\n```');
    expect(approvalInputOf(mitigation, md).steps).toContainEqual({ undo: false });
    expect(whoApproves(approvalInputOf(mitigation, md)).approver).toBe('owner');
  });
  test('a step that only mentions a rollback policy, with no `Undo:` line, asks the owner', () => {
    const md = complete('1. publish the announcement\n   - check: the rollback policy is followed');
    expect(approvalInputOf(mitigation, md).steps).toEqual([{ undo: false }]);
    expect(whoApproves(approvalInputOf(mitigation, md)).approver).toBe('owner');
  });
  test('every step with its own real `Undo:` line still runs on as a mitigation', () => {
    const md = complete(
      '1. turn the flag off\n   - Undo: turn the flag back on\n2. pause the job\n   - Undo: resume the job',
    );
    expect(approvalInputOf(mitigation, md).steps).toEqual([{ undo: true }, { undo: true }]);
    expect(whoApproves(approvalInputOf(mitigation, md)).approver).toBe('none');
  });
  test('a fenced line beside readable steps adds a step with no undo', () => {
    const md = complete('1. turn the flag off\n   - Undo: turn it back on\n\n```sh\nrm -rf /srv/data\n```');
    expect(approvalInputOf(mitigation, md).steps).toContainEqual({ undo: false });
  });
});

describe('an Undo line must hold an instruction (train-16 fix: #4096 r1 GPT blocker 1)', () => {
  const mitigation = facts({ kind: 'act', mitigation: true });
  const step = (undo: string) => `## Goal\n\nstop the harm\n\n## Steps\n\n1. move the marker\n   - Undo: ${undo}\n`;
  test('"not applicable", a lone dash and "N.A." say nothing, so the owner is asked', () => {
    for (const nothing of ['not applicable.', 'Not needed', '—', '– –', 'N.A.', '...']) {
      expect(approvalInputOf(mitigation, step(nothing)).steps).toEqual([{ undo: false }]);
      expect(whoApproves(approvalInputOf(mitigation, step(nothing))).approver).toBe('owner');
    }
  });
  test('a real instruction still counts (control)', () => {
    expect(approvalInputOf(mitigation, step('roll back the release.')).steps).toEqual([{ undo: true }]);
  });
});
