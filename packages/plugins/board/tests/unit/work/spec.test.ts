import { describe, expect, test } from 'bun:test';
import {
  WORK_KINDS,
  requiredSections,
  plainLines,
  specSection,
  specSectionList,
  specTemplate,
  validateSpec,
} from '../../../contract/index.ts';

/** A run of backticks: a code fence delimiter. */
const bt = (count: number): string => '`'.repeat(count);

describe('requiredSections', () => {
  test('a tiny make needs only Goal and Done when', () => {
    expect(requiredSections('make', 'minimal')).toEqual(['Goal', 'Done when']);
  });

  test('the required set grows with depth and never shrinks', () => {
    for (const kind of WORK_KINDS) {
      const minimal = requiredSections(kind, 'minimal');
      const standard = requiredSections(kind, 'standard');
      const full = requiredSections(kind, 'full');
      expect(standard).toEqual(expect.arrayContaining([...minimal]));
      expect(full).toEqual(expect.arrayContaining([...standard]));
      expect(full.length).toBeGreaterThan(minimal.length);
    }
  });

  test('a full make spec needs every section but Performance', () => {
    expect(requiredSections('make', 'full')).toEqual([
      'Goal',
      'Done when',
      'Approach',
      'Decisions',
      'Not doing',
      'Risk',
      'Repos',
      'Built check',
      'Proven check',
      'Rollback',
    ]);
  });

  test('Performance is required only when triage ranked parameters, and only from standard', () => {
    expect(requiredSections('make', 'standard', { performance: true })).toContain('Performance');
    expect(requiredSections('make', 'standard')).not.toContain('Performance');
    expect(requiredSections('make', 'minimal', { performance: true })).not.toContain('Performance');
  });

  test("the headings of the other kinds are the model's", () => {
    expect(requiredSections('find-out', 'full')).toEqual([
      'Question',
      'Why it matters',
      'Method',
      'Bound',
      'Answer looks like',
      'If inconclusive',
    ]);
    expect(requiredSections('act', 'full')).toEqual(['Goal', 'Preconditions', 'Steps', 'Abort if']);
    expect(requiredSections('watch', 'full')).toEqual([
      'What',
      'Probe',
      'Every',
      'Something happened when',
      'Window',
      'Wake',
      'Then',
    ]);
  });
});

describe('specTemplate', () => {
  test.each(WORK_KINDS)('the %s template carries every section its depth requires, in order', kind => {
    for (const depth of ['minimal', 'standard', 'full'] as const) {
      const template = specTemplate(kind, depth);
      const positions = requiredSections(kind, depth).map(name => template.indexOf(`\n## ${name}\n`));
      expect(positions.every(at => at >= 0)).toBe(true);
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    }
  });

  test('an unfilled template fails validation: placeholder comments do not count as words', () => {
    for (const kind of WORK_KINDS) {
      expect(validateSpec(kind, 'full', specTemplate(kind, 'full'))).toEqual(requiredSections(kind, 'full'));
    }
  });

  test('the Performance section appears in the template when asked', () => {
    expect(specTemplate('make', 'standard')).not.toContain('## Performance');
    expect(specTemplate('make', 'standard', { performance: true })).toContain('## Performance');
  });

  test('a smaller depth gives a shorter template', () => {
    expect(specTemplate('make', 'minimal')).not.toContain('## Approach');
  });
});

describe('validateSpec', () => {
  test('a tiny make with Goal and Done when passes', () => {
    expect(
      validateSpec('make', 'minimal', '## Goal\nFix the typo.\n\n## Done when\nG1: the page says "receive".\n'),
    ).toEqual([]);
  });

  test('names the missing sections, in template order', () => {
    expect(validateSpec('make', 'standard', '## Goal\nx\n\n## Done when\ny\n')).toEqual([
      'Approach',
      'Decisions',
      'Not doing',
      'Risk',
      'Built check',
    ]);
  });

  test('a lacking spec for depth is refused, but the same words pass at a lower depth', () => {
    const spec = '## Goal\nx\n## Done when\ny\n';
    expect(validateSpec('make', 'minimal', spec)).toEqual([]);
    expect(validateSpec('make', 'full', spec).length).toBeGreaterThan(0);
  });

  test('an empty spec lacks everything', () => {
    expect(validateSpec('act', 'minimal', '')).toEqual(['Goal', 'Steps']);
  });

  test('a heading with nothing under it is missing', () => {
    expect(validateSpec('make', 'minimal', '## Goal\n\n## Done when\nG1: ok\n')).toEqual(['Goal']);
    expect(validateSpec('make', 'minimal', '## Goal\n<!-- later -->\n\n## Done when\nG1: ok\n')).toEqual(['Goal']);
  });

  test('headings match case-insensitively and ignore surrounding space', () => {
    expect(validateSpec('make', 'minimal', '##   goal  \nx\n## DONE WHEN\ny')).toEqual([]);
  });

  test('only level-two headings count; a ### or # heading is not a section', () => {
    expect(validateSpec('make', 'minimal', '# Goal\nx\n### Done when\ny')).toEqual(['Goal', 'Done when']);
  });

  test('a ### subheading is part of its section, not the end of it', () => {
    expect(validateSpec('make', 'minimal', '## Goal\n### Why\nbecause\n## Done when\nG1: ok')).toEqual([]);
  });

  test('a heading inside a code fence is not a section', () => {
    const spec = '## Goal\n```md\n## Done when\nnope\n```\n';
    expect(validateSpec('make', 'minimal', spec)).toEqual(['Done when']);
  });

  test('a fence alone counts as words under its section', () => {
    expect(validateSpec('make', 'minimal', '## Goal\n```\nmake ship\n```\n## Done when\nok')).toEqual([]);
  });

  test('a find-out needs a Bound at every depth, even minimal: with none it is never inside its bound', () => {
    expect(requiredSections('find-out', 'minimal')).toEqual(['Question', 'Bound', 'Answer looks like']);
    const spec = '## Question\nWhich build step is slow?\n## Answer looks like\nA named step and measured time.';
    expect(validateSpec('find-out', 'minimal', spec)).toEqual(['Bound']);
    expect(validateSpec('find-out', 'minimal', spec + '\n## Bound\n1 hour, no money')).toEqual([]);
  });

  test('a longer fence is not closed by a shorter one: sections shown as example code are not sections', () => {
    const spec = ['## Goal', `${bt(4)}md`, bt(3), '## Done when', 'This is only example code.', bt(4)].join('\n');
    expect(validateSpec('make', 'minimal', spec)).toEqual(['Done when']);
  });

  test('a fence closed by another fence character does not close', () => {
    const spec = ['## Goal', bt(3), '~~~', '## Done when', bt(3), 'x'].join('\n');
    expect(validateSpec('make', 'minimal', spec)).toEqual(['Done when']);
  });

  test('an empty code block is not words under its section', () => {
    const spec = ['## Goal', bt(3), bt(3), '## Done when', 'Check.'].join('\n');
    expect(validateSpec('make', 'minimal', spec)).toEqual(['Goal']);
  });

  test('a comment that never closes hides everything after it', () => {
    expect(validateSpec('make', 'minimal', '<!--\n## Goal\nx\n## Done when\ny')).toEqual(['Goal', 'Done when']);
    expect(validateSpec('make', 'minimal', '## Goal\nx\n## Done when <!-- never closed\ny')).toEqual(['Done when']);
  });

  test('a comment that closes on a later line ends there, and a comment opener inside a code block is code', () => {
    expect(validateSpec('make', 'minimal', '## Goal\nsay <!-- aside\nmore aside -->\n## Done when\nG1')).toEqual([]);
    const code = ['## Goal', bt(3), '<!--', bt(3), '## Done when', 'G1'].join('\n');
    expect(validateSpec('make', 'minimal', code)).toEqual([]);
  });

  test('a heading may carry closing hashes or up to three leading spaces', () => {
    expect(validateSpec('make', 'minimal', '## Goal ##\nx\n   ## Done when\ny')).toEqual([]);
    expect(validateSpec('make', 'minimal', '    ## Goal\nx\n## Done when\ny')).toEqual(['Goal']);
  });

  test('a heading inside an HTML comment is not a section', () => {
    expect(validateSpec('make', 'minimal', '<!--\n## Goal\nx\n-->\n## Done when\ny')).toEqual(['Goal']);
  });

  test('Performance is required when asked', () => {
    const spec =
      '## Goal\nx\n## Done when\ny\n## Approach\na\n## Decisions\nd\n## Not doing\nn\n## Risk\nr\n## Built check\nb\n';
    expect(validateSpec('make', 'standard', spec)).toEqual([]);
    expect(validateSpec('make', 'standard', spec, { performance: true })).toEqual(['Performance']);
  });

  test('windows line endings and a missing final newline are fine', () => {
    expect(validateSpec('make', 'minimal', '## Goal\r\nx\r\n## Done when\r\ny')).toEqual([]);
  });

  test('a filled find-out, act and watch spec pass at full depth', () => {
    const fill = (names: readonly string[]): string => names.map(name => `## ${name}\ntext\n`).join('\n');
    for (const kind of ['find-out', 'act', 'watch'] as const) {
      expect(validateSpec(kind, 'full', fill(requiredSections(kind, 'full')))).toEqual([]);
    }
  });
});

describe('plainLines', () => {
  test('is the lines the spec says in the open under one heading: comments out, trimmed, the name read without case', () => {
    const spec = '# T\n## Goal\nx\n## Built check\n<!-- hint -->\n  merged green  \n\n## Rollback\nundo\n';
    expect(plainLines(spec, 'Built check')).toEqual(['merged green']);
    expect(plainLines(spec, 'built CHECK')).toEqual(['merged green']);
    expect(plainLines(spec, 'Rollback')).toEqual(['undo']);
  });

  test('is undefined for a section the spec has not got, and empty for a heading with nothing under it', () => {
    expect(plainLines('## Goal\nx\n', 'Built check')).toBeUndefined();
    expect(plainLines('## Built check\n<!-- only a hint -->\n## Goal\nx\n', 'Built check')).toEqual([]);
  });

  test('leaves out a fence (its delimiters and lines), and never reads a heading inside a fence as a heading', () => {
    const spec = `## Built check\n${bt(3)}\n## Goal\nmerged green\n${bt(3)}\n`;
    expect(plainLines(spec, 'Built check')).toEqual([]);
    expect(plainLines(spec, 'Goal')).toBeUndefined();
    expect(plainLines(`## Built check\nmerged green\n${bt(3)}sh\nrun it\n${bt(3)}\n`, 'Built check')).toEqual([
      'merged green',
    ]);
  });

  test('leaves out indented code (four columns or a tab, outside a fence) and keeps a line with less indent', () => {
    expect(plainLines('## Built check\n\n    merged green\n\n## Rollback\nx\n', 'Built check')).toEqual([]);
    expect(plainLines('## Built check\n\n\tmerged green\n', 'Built check')).toEqual([]);
    expect(plainLines('## Built check\n\n  \t merged green\n', 'Built check')).toEqual([]);
    expect(plainLines('## Built check\n\n   merged green\n', 'Built check')).toEqual(['merged green']);
    expect(plainLines('## Built check\n\n    \n', 'Built check')).toEqual([]);
  });

  test('joins a heading written twice, and stops at a title or a section of the same level', () => {
    const spec = '## Built check\none\n# Next title\nnot here\n## Built check\ntwo\n';
    expect(plainLines(spec, 'Built check')).toEqual(['one', 'two']);
  });

  test('leaves what the list and words readers read unchanged: an indented line is still a detail and still words', () => {
    const spec = '## Done when\n\n- G1: a\n    - nested\n    more\n';
    expect(specSectionList(spec, 'Done when')).toEqual({
      items: [
        { text: 'G1: a', top: true },
        { text: 'nested', top: false },
      ],
      details: ['more'],
      prose: [],
    });
    expect(specSection(spec, 'Done when')).toBe('- G1: a\n    - nested\n    more');
  });
});

describe('specSection', () => {
  const doc = `# Make spec\n\n## Done when\n\n- G1: a\n<!-- a comment -->\n\n${bt(3)}\n## Not a heading\n${bt(3)}\n\n## Built check\n\n- run: x\n\n## Done when\n\n- G2: b\n`;

  test('answers the words under a heading, case-blind, comments out and code kept', () => {
    expect(specSection(doc, 'Built check')).toBe('- run: x');
    expect(specSection(doc, 'done WHEN')).toContain('## Not a heading');
    expect(specSection(doc, 'done when')).not.toContain('a comment');
  });

  test('a heading named twice is one section, and a heading in a code block is no heading', () => {
    expect(specSection(doc, 'Done when')).toContain('- G2: b');
    expect(specSection(doc, 'Not a heading')).toBeUndefined();
  });

  test('a missing heading is undefined and an empty one is the empty string', () => {
    expect(specSection(doc, 'Rollback')).toBeUndefined();
    expect(specSection('## Rollback\n\n<!-- hint -->\n', 'Rollback')).toBe('');
  });
});

describe('specSectionList', () => {
  const list = (body: string) => specSectionList(`## Done when\n${body}\n`, 'done when');

  test('a missing heading is undefined and an empty one has no items and no prose', () => {
    expect(specSectionList('## Goal\nx', 'Done when')).toBeUndefined();
    expect(list('<!-- hint -->')).toEqual({ items: [], details: [], prose: [] });
  });

  test('every bullet and number style is an item; the smallest indent is the top level', () => {
    expect(list('- a\n* b\n+ c\n1. d\n2) e')?.items.map(item => item.top)).toEqual([true, true, true, true, true]);
    expect(list(' - a\n  - b\n - c')?.items).toEqual([
      { text: 'a', top: true },
      { text: 'b', top: false },
      { text: 'c', top: true },
    ]);
    expect(list('\t- a\n- b')?.items.map(item => item.top)).toEqual([false, true]);
  });

  test('a detail line continues the item above; any other line is prose', () => {
    expect(list('- a\n  more of a\nloose\n  after loose\n-x\n---')).toEqual({
      items: [{ text: 'a', top: true }],
      details: ['more of a'],
      prose: ['loose', 'after loose', '-x', '---'],
    });
  });

  test('a code fence holds example text: neither items nor prose, and its delimiters are skipped', () => {
    expect(list('- a\n```md\n- b\nprose\n```\n~~~\n+ c\n~~~')).toEqual({
      items: [{ text: 'a', top: true }],
      details: [],
      prose: [],
    });
  });

  test('a bare marker is an empty item', () => {
    expect(list('-')?.items).toEqual([{ text: '', top: true }]);
  });
});
