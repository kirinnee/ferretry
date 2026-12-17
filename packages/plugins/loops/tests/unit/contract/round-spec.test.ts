import { describe, expect, test } from 'bun:test';
import { checkName, readMakeSpec } from '../../../contract/index.ts';

const spec = (done: string, built: string): string =>
  `# Make spec\n\n## Goal\n\nWords.\n\n## Done when\n\n${done}\n\n## Built check\n\n${built}\n`;

describe('readMakeSpec: a misplaced goal or command is refused, never dropped (r3 O1)', () => {
  test('a goal one space in (mixed indent) is refused with a sentence naming it', () => {
    const read = readMakeSpec(
      spec('- G1: a blank name writes no row\n - G2: an old record still opens', '- run: bun test (proves G1, G2)'),
    );
    if (read.ok) throw new Error('expected a refusal');
    expect(read.error.join(' ')).toContain('G2 is indented under another item in `Done when`: put it at the top level');
  });

  test('a command one space in is refused, not silently never run', () => {
    const read = readMakeSpec(spec('- G1: a', '- run: bun test (proves G1)\n - run: bun run lint (proves G1)'));
    if (read.ok) throw new Error('expected a refusal');
    expect(read.error.join(' ')).toContain('command is indented under another item');
    expect(read.error.join(' ')).toContain('bun run lint');
  });

  test('a CI check one space in is refused too', () => {
    const read = readMakeSpec(spec('- G1: a', '- run: bun test (proves G1)\n - check: lint (proves G1)'));
    expect(read.ok).toBe(false);
  });

  test('a numbered list with the second goal indented two spaces is refused', () => {
    const read = readMakeSpec(spec('1. G1: a\n  2. G2: b', '- run: x (proves G1, G2)'));
    if (read.ok) throw new Error('expected a refusal');
    expect(read.error.join(' ')).toContain('G2 is indented');
  });

  test('a plain detail under a goal is still a detail, and a whole list indented together still reads', () => {
    const detail = readMakeSpec(
      spec('- G1: a\n  - the details of it\n    - and more', '- run: x (proves G1)\n  - a note on it'),
    );
    expect(detail.ok).toBe(true);
    const whole = readMakeSpec(spec('  - G1: a\n  - G2: b', '  - run: x (proves G1, G2)'));
    expect(whole.ok).toBe(true);
  });
});

describe('readMakeSpec', () => {
  test('reads goals and the checks that prove them', () => {
    const read = readMakeSpec(
      spec(
        '- G1: the refusal writes no row\n- G2: lint is clean',
        '- run: `bun test packages/x` (proves G1)\n- check: lint (proves G2)',
      ),
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.goals.map(goal => goal.id)).toEqual(['G1', 'G2']);
    expect(read.value.goals[0]?.text).toBe('the refusal writes no row');
    expect(read.value.checks.map(checkName)).toEqual(['local:bun test packages/x', 'ci:lint']);
    expect(read.value.checks[0]?.proves).toEqual(['G1']);
  });

  test('a CI check name written in backticks keeps its spaces exactly; a command is read trimmed', () => {
    const read = readMakeSpec(spec('- G1: a\n- G2: b', '- check: `lint ` (proves G1)\n- run: `bun test ` (proves G2)'));
    if (!read.ok) throw new Error(read.error.join('; '));
    expect(read.value.checks.map(checkName)).toEqual(['ci:lint ', 'local:bun test']);
  });

  test('a backticked CI check name of only spaces is blank, and `lint` and `lint ` are two distinct checks', () => {
    const blank = readMakeSpec(spec('- G1: a', '- check: `  ` (proves G1)'));
    expect(blank.ok).toBe(false);
    const two = readMakeSpec(spec('- G1: a\n- G2: b', '- check: lint (proves G1)\n- check: `lint ` (proves G2)'));
    expect(two.ok).toBe(true);
  });

  test('a goal no check names is refused at the start, not after five rounds', () => {
    const read = readMakeSpec(spec('- G1: a\n- G2: b', '- run: bun test (proves G1)'));
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.join(' ')).toContain('no check proves G2');
  });

  test('a check that proves an unknown goal is refused', () => {
    const read = readMakeSpec(spec('- G1: a', '- run: bun test (proves G1, G9)'));
    if (read.ok) throw new Error('expected a refusal');
    expect(read.error.join(' ')).toContain('proves G9, which `Done when` does not list');
  });

  test('every problem is named at once, so a lead fixes the spec once', () => {
    const read = readMakeSpec(spec('nothing here', 'bun test'));
    if (read.ok) throw new Error('expected a refusal');
    expect(read.error.length).toBeGreaterThanOrEqual(3);
  });

  test('a Built check line that is neither run: nor check: is refused rather than dropped', () => {
    const read = readMakeSpec(spec('- G1: a', '- run: bun test (proves G1)\n- also lint it'));
    if (read.ok) throw new Error('expected a refusal');
    expect(read.error.join(' ')).toContain('must be `- run: <command>` or `- check: <name>`');
  });

  test('a missing section, a repeated goal and a repeated check are each refused', () => {
    expect(readMakeSpec('# Make spec\n\n## Goal\n\nWords.\n').ok).toBe(false);
    const twice = readMakeSpec(spec('- G1: a\n- G1: b', '- run: x (proves G1)\n- run: x (proves G1)'));
    if (twice.ok) throw new Error('expected a refusal');
    expect(twice.error.join(' ')).toContain('goal G1 is listed twice');
    expect(twice.error.join(' ')).toContain('is listed twice in `Built check`');
  });

  test('a heading inside a code block is not a section', () => {
    const fenced = '# Make spec\n\n```\n## Done when\n- G1: a\n```\n\n## Built check\n\n- run: x\n';
    expect(readMakeSpec(fenced).ok).toBe(false);
  });

  test('a command with a control character or no words is refused', () => {
    const read = readMakeSpec(spec('- G1: a', '- run: `   `\n- run: echo \u0007 (proves G1)'));
    expect(read.ok).toBe(false);
  });
});

describe('a goal is never dropped (R1: G10)', () => {
  test('a top-level item in Done when that is not a well-formed goal is refused with a sentence', () => {
    const read = readMakeSpec(spec('- G1: a\n- G2: b\n- Existing records still open', '- run: x (proves G1, G2)'));
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.error).toHaveLength(1);
      expect(read.error[0]).toContain('not a goal');
      expect(read.error[0]).toContain('Existing records still open');
    }
  });

  test('an id with too many digits, or a goal-like word, is refused too', () => {
    const read = readMakeSpec(spec('- G1: a\n- G1234: too long an id\n1. Goals: none', '- run: x (proves G1)'));
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.filter(problem => problem.includes('not a goal'))).toHaveLength(2);
  });

  test('an indented item or an indented continuation line is a detail of the goal above it, never a goal', () => {
    const read = readMakeSpec(
      spec(
        '- G1: a\n  - detail: the empty name\n    - deeper\n  continues the goal\n\t* tabbed detail\n- G2: b',
        '- run: x (proves G1, G2)',
      ),
    );
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.value.goals.map(goal => goal.id)).toEqual(['G1', 'G2']);
  });

  test('every bullet and number style is a list item, so a top-level + or 1) item is refused', () => {
    for (const bad of ['+ Existing records still open', '* Existing records still open', '3) Existing records open']) {
      const read = readMakeSpec(spec(`- G1: a\n- G2: b\n${bad}`, '- run: x (proves G1, G2)'));
      if (read.ok) throw new Error(`expected a refusal of ${bad}`);
      expect(read.error).toHaveLength(1);
      expect(read.error[0]).toContain('not a goal');
      expect(read.error[0]).toContain('Existing records');
    }
  });

  test('a bare list marker with nothing after it is an item that is not a goal', () => {
    const read = readMakeSpec(spec('- G1: a\n-', '- run: x (proves G1)'));
    if (read.ok) throw new Error('expected a refusal');
    expect(read.error.join(' ')).toContain('not a goal');
  });

  test('a prose line under Done when is refused with a sentence, never dropped', () => {
    const read = readMakeSpec(spec('Every goal below is proved.\n\n- G1: a', '- run: x (proves G1)'));
    if (read.ok) throw new Error('expected a refusal');
    expect(read.error).toHaveLength(1);
    expect(read.error[0]).toContain('is not a goal');
    expect(read.error[0]).toContain('Every goal below is proved.');
  });

  test('prose that follows a detail line is prose, and an indented line before any item is prose', () => {
    const read = readMakeSpec(
      spec('  Before the list.\n- G1: a\nAfter the list.\n  indented after prose', '- run: x (proves G1)'),
    );
    if (read.ok) throw new Error('expected a refusal');
    expect(read.error).toHaveLength(3);
  });

  test('a list indented as a whole keeps its goals at the top level, so a missing proof is still refused', () => {
    const read = readMakeSpec(spec(' - G1: a\n - G2: b', '- run: x (proves G1)'));
    if (read.ok) throw new Error('expected a refusal');
    expect(read.error).toEqual(['no check proves G2: add `(proves G2)` to the check that shows it']);
    expect(readMakeSpec(spec('\t- G1: a\n\t- G2: b', '- run: x (proves G1, G2)')).ok).toBe(true);
  });

  test('nothing inside a code fence is a goal, and a fence alone says nothing', () => {
    const fenced = spec(
      '- G1: a\n\n```\n- G2: an example\n+ not a goal\n```\n\n~~~\nprose in a fence\n~~~',
      '- run: x (proves G1)',
    );
    const read = readMakeSpec(fenced);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.value.goals.map(goal => goal.id)).toEqual(['G1']);
    expect(readMakeSpec(spec('```\n- G1: a\n```', '- run: x')).ok).toBe(false);
  });
});

describe('Built check reads the same list (R1: G10)', () => {
  test('a fenced example is never a command', () => {
    const read = readMakeSpec(spec('- G1: a', '- run: x (proves G1)\n\n```\n- run: echo example\n```'));
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.value.checks.map(checkName)).toEqual(['local:x']);
  });

  test('an indented item that is not a command is a detail of the check above it; an indented run: is refused (r3 O1)', () => {
    const read = readMakeSpec(spec('- G1: a', '- run: x (proves G1)\n  - see the lint notes\n  note about it'));
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.value.checks.map(checkName)).toEqual(['local:x']);
    expect(readMakeSpec(spec('- G1: a', '- run: x (proves G1)\n  - run: echo detail')).ok).toBe(false);
  });

  test('a list indented as a whole is still the checks, and a prose line is refused', () => {
    const read = readMakeSpec(spec('- G1: a', ' - run: x (proves G1)\n - check: lint (proves G1)'));
    expect(read.ok).toBe(true);
    const prose = readMakeSpec(spec('- G1: a', '- run: x (proves G1)\nthen also lint'));
    if (prose.ok) throw new Error('expected a refusal');
    expect(prose.error[0]).toContain('then also lint');
  });
});

describe('ONE TOTAL RULE over every line of Done when and Built check (r4 O2-2)', () => {
  const GOALS = '- G1: a\n- G2: b';
  const BUILT = '- run: bun test packages/x (proves G1)\n- check: lint (proves G2)';
  const refused = (done: string, built = BUILT): string => {
    const read = readMakeSpec(spec(done, built));
    if (read.ok) throw new Error('expected a refusal');
    return read.error.join(' | ');
  };

  test('Q2a: a goal written as an unmarked continuation line under G2 is refused, not dropped', () => {
    const said = refused('- G1: a\n- G2: b\n  G3: an old record still opens');
    expect(said).toContain('G3 is indented under another item in `Done when`: put it at the top level');
    expect(said).toContain('an old record still opens');
  });

  test('Q2b: a command written as an unmarked continuation line is refused, so lint is never silently unrun', () => {
    const said = refused(
      GOALS,
      '- run: bun test packages/x (proves G1)\n  run: bun run lint (proves G1)\n- check: lint (proves G2)',
    );
    expect(said).toContain('a command is indented under another item in `Built check`');
    expect(said).toContain('bun run lint');
  });

  test('Q2c: an indented task-list goal is refused', () => {
    expect(refused('- G1: a\n- G2: b\n  - [ ] G3: c')).toContain('G3 is indented under another item');
    expect(refused('- G1: a\n- G2: b\n  - [x] G3: c')).toContain('G3 is indented under another item');
  });

  test('Q2d: an indented command in backticks is refused', () => {
    expect(
      refused(GOALS, '- run: bun test packages/x (proves G1)\n  - `run: bun run lint`\n- check: lint (proves G2)'),
    ).toContain('a command is indented under another item');
  });

  test('the rule is total: numbering, emphasis, quotes, ticks and case never hide a criterion', () => {
    for (const hidden of [
      '1. G3: c',
      '**G3**: c',
      '_G3_: c',
      '> G3: c',
      '`G3: c`',
      'g3: c',
      '- [ ] **`G3: c`**',
      '2) [x] G3: c',
    ]) {
      expect(refused(`${GOALS}\n  ${hidden}`).toUpperCase()).toContain('G3 IS INDENTED UNDER ANOTHER ITEM');
      expect(refused(`${GOALS}\n  - ${hidden}`).toUpperCase()).toContain('G3 IS INDENTED UNDER ANOTHER ITEM');
    }
    for (const hidden of ['run: bun run lint', '- [ ] run: x', '`check: lint`', '**run**: x', 'Run: x', '> check: y']) {
      expect(refused(GOALS, `${BUILT}\n  ${hidden}`)).toContain('a command is indented under another item');
    }
  });

  test('a command in Done when and a goal in Built check are misplaced too: both sections get the one rule', () => {
    expect(refused('- G1: a\n- G2: b\n  run: x')).toContain('a command is indented under another item in `Done when`');
    expect(refused(GOALS, `${BUILT}\n  G3: c`)).toContain('G3 is indented under another item in `Built check`');
  });

  test('ordinary details and continuations are still just details', () => {
    const read = readMakeSpec(
      spec(
        '- G1: a\n  more words about a\n  - the empty name\n    - [ ] a sub-step\n- G2: b\n  Gandalf is not a goal',
        '- run: bun test packages/x (proves G1)\n  runs the suite\n  - a note\n- check: lint (proves G2)',
      ),
    );
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.value.goals.map(goal => goal.id)).toEqual(['G1', 'G2']);
  });
});
