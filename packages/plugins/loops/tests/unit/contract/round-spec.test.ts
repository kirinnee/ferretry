import { describe, expect, test } from 'bun:test';
import { checkName, readMakeSpec } from '../../../contract/index.ts';

const spec = (done: string, built: string): string =>
  `# Make spec\n\n## Goal\n\nWords.\n\n## Done when\n\n${done}\n\n## Built check\n\n${built}\n`;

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

  test('an indented item is a detail of the goal above it, and prose between items is not a list item', () => {
    const read = readMakeSpec(
      spec(
        'Every goal below is proved.\n\n- G1: a\n  - detail: the empty name\n  - detail: the blank name',
        '- run: x (proves G1)',
      ),
    );
    expect(read.ok).toBe(true);
  });
});
