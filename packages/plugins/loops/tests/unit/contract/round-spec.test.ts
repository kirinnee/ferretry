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
    expect(read.value.checks.map(checkName)).toEqual(['run: bun test packages/x', 'lint']);
    expect(read.value.checks[0]?.proves).toEqual(['G1']);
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
