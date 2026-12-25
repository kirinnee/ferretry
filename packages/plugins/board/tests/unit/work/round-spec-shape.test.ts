import { describe, expect, test } from 'bun:test';
import { readMakeSpec, readyForRounds, shapeMakeSpec } from '../../../contract/index.ts';

const spec = (done: string, built: string): string =>
  `# Make spec\n\n## Goal\n\nWords.\n\n## Done when\n\n${done}\n\n## Built check\n\n${built}\n`;

const checksOf = (markdown: string) => {
  const read = readMakeSpec(markdown);
  if (!read.ok) throw new Error(read.error.join('; '));
  return read.value;
};

describe('shapeMakeSpec: the Board writes the form around the lead’s own words', () => {
  test('a bare run: line proves every goal when no check names one', () => {
    const shaped = shapeMakeSpec(
      spec('- G1: a name in use gets a number\n- G2: a free name is unchanged', '- run: bun test'),
    );
    expect(shaped.markdown).toContain('- run: bun test (proves G1, G2)');
    expect(checksOf(shaped.markdown).checks).toEqual([{ kind: 'run', command: 'bun test', proves: ['G1', 'G2'] }]);
  });

  test('a run line with no goals proves every goal (the second real case)', () => {
    const shaped = shapeMakeSpec(spec('- G1: a\n- G2: b', '- run: bun test'));
    expect(shaped.markdown).toContain('- run: bun test (proves G1, G2)');
    expect(readMakeSpec(shaped.markdown).ok).toBe(true);
  });

  test('a command written after run: stays a run line, a sentence does not become one', () => {
    expect(shapeMakeSpec(spec('- G1: a', 'run: bun test packages/x')).markdown).toContain(
      '- run: bun test packages/x (proves G1)',
    );
    const sentence = shapeMakeSpec(spec('- G1: a', 'bun test passes, with tests for G1.'));
    expect(sentence.markdown).toContain('\nbun test passes, with tests for G1.\n');
    expect(sentence.changes).toEqual([]);
  });

  test('goals without an id get the next ids; bold and ticked ids become `G1:`', () => {
    const shaped = shapeMakeSpec(
      spec(
        '- **G1** the first thing\n- `G2` the second thing\n- the third thing\n- G9: kept\n- the fourth thing',
        '- run: x (proves G1)',
      ),
    );
    expect(shaped.markdown).toContain(
      '- G1: the first thing\n- G2: the second thing\n- G10: the third thing\n- G9: kept\n- G11: the fourth thing',
    );
  });

  test('the same command twice is one line with the goals of both', () => {
    const shaped = shapeMakeSpec(
      spec(
        '- G1: a\n- G2: b\n- G3: c',
        '- run: bun test (proves G1)\n- run: bun test (proves G2, G3)\n- check: lint (proves G1)',
      ),
    );
    expect(shaped.markdown).toContain('- run: bun test (proves G1, G2, G3)');
    expect(shaped.markdown.match(/run: bun test/gu)?.length).toBe(1);
    const read = checksOf(shaped.markdown);
    expect(read.checks.map(check => check.proves)).toEqual([['G1', 'G2', 'G3'], ['G1']]);
  });

  test('a goal no check names while another check names goals is not guessed: the reader refuses it', () => {
    const shaped = shapeMakeSpec(spec('- G1: a\n- G2: b', '- run: bun test (proves G1)\n- run: bun run lint'));
    expect(shaped.changes).toEqual([]);
    const read = readMakeSpec(shaped.markdown);
    expect(read.ok).toBe(false);
  });

  test('a spec already in the form comes back as the same text, and shaping twice changes nothing more', () => {
    const right = spec('- G1: a\n- G2: b', '- run: bun test (proves G1, G2)');
    expect(shapeMakeSpec(right)).toEqual({ markdown: right, changes: [] });
    const once = shapeMakeSpec(spec('- a\n- b', '- run: bun test'));
    expect(shapeMakeSpec(once.markdown)).toEqual({ markdown: once.markdown, changes: [] });
  });

  test('keeps the line endings, the order and every word', () => {
    const crlf = spec('- first words\n- second words', '- run: bun test').replace(/\n/gu, '\r\n');
    const shaped = shapeMakeSpec(crlf);
    expect(shaped.markdown).not.toMatch(/[^\r]\n/u);
    expect(shaped.markdown).toContain('- G1: first words\r\n- G2: second words');
    expect(shaped.markdown.indexOf('first words')).toBeLessThan(shaped.markdown.indexOf('second words'));
  });

  test('leaves a line in a code fence or a comment alone', () => {
    const text = spec('- a\n\n```\n- not a goal\n```\n<!-- - hidden -->', '- run: bun test\n\n```\n`bun lint`\n```');
    const shaped = shapeMakeSpec(text);
    expect(shaped.markdown).toContain('```\n- not a goal\n```');
    expect(shaped.markdown).toContain('```\n`bun lint`\n```');
    expect(shaped.markdown).toContain('<!-- - hidden -->');
  });
});

describe('shapeMakeSpec: what a model writes every day', () => {
  test('a command in ticks, with or without words around it, is no command: the plan is left as written and refused with the form', () => {
    for (const built of ['`bun test`', '- `bun test`', '- `bun test` passes', 'Run `bun test` and see green.', '- `bun test` (proves G1)']) {
      const text = spec('- G1: a', built);
      expect(shapeMakeSpec(text).markdown).toBe(text);
      expect(readMakeSpec(text).ok).toBe(false);
      expect(readyForRounds(text).refusal).toContain('write `- run:` before the command: only that form is a command');
    }
  });

  test('a check box is form: goals and checks lose it, not a word', () => {
    const shaped = shapeMakeSpec(spec('- [ ] G1: first\n- [x] second', '- [ ] run: bun test'));
    expect(shaped.markdown).toContain('- G1: first\n- G2: second');
    expect(shaped.markdown).toContain('- run: bun test (proves G1, G2)');
    expect(readMakeSpec(shaped.markdown).ok).toBe(true);
  });

  test('proves written with a dash, a colon, an and or no brackets is written in the form', () => {
    for (const written of [
      '- run: bun test - proves G1, G2',
      '- run: bun test — proves G1, G2',
      '- run: bun test: proves G1 and G2',
      '- run: bun test, proves G1, G2.',
      '- run: bun test proves G1, G2',
    ]) {
      const shaped = shapeMakeSpec(spec('- G1: a\n- G2: b', written));
      expect(readMakeSpec(shaped.markdown).ok).toBe(true);
      expect(checksOf(shaped.markdown).checks).toEqual([{ kind: 'run', command: 'bun test', proves: ['G1', 'G2'] }]);
    }
  });

  test('a code block of commands under Built check is an example: it is left as written and refused', () => {
    const text = spec('- first\n- second', '```bash\nbun run lint\n$ bun test\n```');
    const shaped = shapeMakeSpec(text);
    expect(shaped.markdown).not.toContain('- run:');
    expect(readMakeSpec(shaped.markdown).ok).toBe(false);
  });

  test('a code block that is not commands stays an example', () => {
    const text = spec('- G1: first', '- run: bun test (proves G1)\n\n```\nsome output here\n```');
    expect(shapeMakeSpec(text).markdown).toBe(text);
  });

  test('a chain of known commands is a command', () => {
    const shaped = shapeMakeSpec(spec('- first', '- run: bun install && bun test'));
    expect(checksOf(shaped.markdown).checks).toEqual([
      { kind: 'run', command: 'bun install && bun test', proves: ['G1'] },
    ]);
    const sentence = shapeMakeSpec(spec('- first', '- bun install && see the result'));
    expect(readMakeSpec(sentence.markdown).ok).toBe(false);
  });
});

/** The case of a refused plan: made-up plans in the shapes the first real runs refused, and the everyday ones. */
const REFUSED: Readonly<Record<string, string>> = {
  'a prose goal after the list and a bare command': spec(
    '- G1: a name not in use comes back unchanged\n- G2: a name in use gets the first free number\n\nBefore it reaches main, a reviewer other than the builder must pass it.',
    '- run: bun test',
  ),
  'a prose goal and the same command once per goal': spec(
    '- G1: a\n- G2: b\n\nA reviewer other than the builder must pass it.',
    '- run: bun test (proves G1)\n- run: bun test (proves G2)',
  ),
  'goals in bold and a prose line after them': spec(
    '- **G1** first\n- **G2** second\n\nEach has a test.',
    '- run: bun test',
  ),
  'a sentence among numbered goals': spec(
    '1. first\n2. second\nA reviewer looks at it.',
    '- run: bun test',
  ),
  'a prose goal with a box': spec('- [ ] first\n\nA reviewer looks at it.', '- [ ] run: bun test'),
};

describe('a refused plan comes back with two sections that, copied as they are, pass', () => {
  /** What a lead does with the answer: the two sections of its plan replaced by the block, nothing else changed. */
  const copied = (text: string, block: string): string => {
    const [done = '', built = ''] = block.split('\n\n## Built check\n');
    const without = text
      .replace(/## Done when[\s\S]*?(?=\n## Built check)/u, '')
      .replace(/## Built check[\s\S]*$/u, '');
    return `${without}${done}\n\n## Built check\n${built}\n`;
  };

  for (const [name, text] of Object.entries(REFUSED)) {
    test(name, () => {
      const ready = readyForRounds(text);
      expect(ready.refusal).toBeDefined();
      const block = /rounds read them as they are\):\n([\s\S]*)$/u.exec(ready.refusal ?? '')?.[1];
      expect(block).toBeDefined();
      expect(readMakeSpec(copied(text, block ?? '')).ok).toBe(true);
    });
  }

  test('a check with no command in it has no lines to copy: it says so and shows the form', () => {
    const ready = readyForRounds(spec('- first\n\nA sentence.', 'The tests pass and a reviewer reads the change.'));
    expect(ready.refusal).toContain('only you know the command');
    expect(ready.refusal).toContain('Example (only the form, not part of this plan)');
    expect(ready.refusal).not.toContain('Copy these two sections');
  });

  test('a section with only a code block of prose is not "no section"', () => {
    const ready = readyForRounds(spec('- first', '```\nsome output\n```'));
    expect(ready.refusal).toContain('`Built check` holds no check line');
    expect(ready.refusal).not.toContain('has no `Built check` section');
  });
});

describe('readyForRounds', () => {
  test('the first real case, a sentence among the goals: refused with the two sections to copy', () => {
    const ready = readyForRounds(REFUSED['a prose goal after the list and a bare command'] ?? '');
    expect(ready.refusal).toContain('a `Done when` line is not a goal');
    expect(ready.refusal).toContain('- G3: Before it reaches main');
    expect(ready.refusal).toContain('- run: bun test (proves G1, G2, G3)');
  });

  test('a check that is a sentence: every fault at once', () => {
    const ready = readyForRounds(spec('- G1: a\n- G2: b', 'The tests pass and a reviewer reads the change.'));
    expect(ready.refusal).toContain('a `Built check` line must be');
    expect(ready.refusal).toContain('no check proves G1');
    expect(ready.refusal).toContain('no check proves G2');
  });

  test('the second real case, goals in bold and a bare run line, reads once the Board has written the form', () => {
    const ready = readyForRounds(
      spec(
        '- **G1** `preview(text, length)` is exported.\n- **G2** A note that fits comes back whole.',
        '- run: bun test',
      ),
    );
    expect(ready.refusal).toBeUndefined();
    expect(readMakeSpec(ready.markdown).ok).toBe(true);
  });

  test('the same command once per goal is one line, and the everyday plans read at once', () => {
    const merged = readyForRounds(spec('- G1: a\n- G2: b', '- run: bun test (proves G1)\n- run: bun test (proves G2)'));
    expect(merged.refusal).toBeUndefined();
    expect(checksOf(merged.markdown).checks).toEqual([{ kind: 'run', command: 'bun test', proves: ['G1', 'G2'] }]);
    for (const text of [
      spec('- a title of 200 letters gives at most 80\n- no word is cut', '- run: bun test'),
      spec('1. first\n2. second', '- run: bun test'),
      spec('- [ ] first\n- [ ] second', '- [ ] run: bun test'),
      spec('- first', '- run: bun install && bun test'),
      spec('- G1 — first thing\n- G2 — second', '- run: bun test — proves G1, G2'),
    ])
      expect(readyForRounds(text).refusal).toBeUndefined();
  });

  test('a plan the Board puts right is exactly what the rounds read: the same answer on the stored text', () => {
    const ready = readyForRounds(spec('- a\n- b', '- run: bun test'));
    expect(ready.refusal).toBeUndefined();
    expect(readMakeSpec(ready.markdown)).toEqual(readMakeSpec(shapeMakeSpec(ready.markdown).markdown));
  });
});

describe('shapeMakeSpec: where the program must not guess (the reading of lazaro)', () => {
  test('ids behind a task box are read: no goal is renumbered and each check proves the goal of its own words', () => {
    const shaped = shapeMakeSpec(
      spec('- [ ] G2: b words\n- [ ] G1: a words', '- run: x (proves G1)\n- run: y (proves G2)'),
    );
    const read = checksOf(shaped.markdown);
    expect(read.goals).toEqual([
      { id: 'G2', text: 'b words' },
      { id: 'G1', text: 'a words' },
    ]);
    expect(read.checks).toEqual([
      { kind: 'run', command: 'x', proves: ['G1'] },
      { kind: 'run', command: 'y', proves: ['G2'] },
    ]);
  });

  test('an item without its own id that names a goal inside its words is not numbered', () => {
    const text = spec('- G1: a\n- make sure G2 still holds', '- run: bun test (proves G1)');
    expect(shapeMakeSpec(text).markdown).toBe(text);
    expect(readMakeSpec(text).ok).toBe(false);
  });

  test('a sentence that starts with a tool word is not a command', () => {
    for (const sentence of [
      'make sure nothing breaks',
      'go to the shop and look',
      'task list is long',
      'node is installed',
    ]) {
      const text = spec('- G1: a', `- ${sentence}`);
      expect(shapeMakeSpec(text).markdown).toBe(text);
    }
    expect(checksOf(shapeMakeSpec(spec('- G1: a', '- run: make test')).markdown).checks).toEqual([
      { kind: 'run', command: 'make test', proves: ['G1'] },
    ]);
  });

  test('nothing in ticks is a command, whatever it holds', () => {
    for (const word of ['`src/slugify.js`', '`unit`', '`slugify`', '`./scripts/check.sh`']) {
      const text = spec('- G1: a', `- ${word}`);
      expect(shapeMakeSpec(text).markdown).toBe(text);
      expect(readMakeSpec(text).ok).toBe(false);
    }
  });


  test('the same command with and without ticks is one check', () => {
    const shaped = shapeMakeSpec(
      spec('- G1: a\n- G2: b', '- run: bun test (proves G1)\n- run: `bun test` (proves G2)'),
    );
    expect(checksOf(shaped.markdown).checks).toEqual([{ kind: 'run', command: 'bun test', proves: ['G1', 'G2'] }]);
  });

  test('a goal that wraps onto a second line is one goal: the line is indented, no word changes; after an empty line it is a sentence', () => {
    const shaped = shapeMakeSpec(
      spec('- G1: a goal that is long\ncontinues here\n- G2: b', '- run: bun test (proves G1, G2)'),
    );
    expect(shaped.markdown).toContain('- G1: a goal that is long\n  continues here\n- G2: b');
    expect(readMakeSpec(shaped.markdown).ok).toBe(true);
    const apart = spec('- G1: a\n\nA sentence on its own.', '- run: bun test (proves G1)');
    expect(shapeMakeSpec(apart).markdown).toBe(apart);
    expect(readMakeSpec(apart).ok).toBe(false);
  });

  test('a code block under Built check is no command: no lines to copy, the answer says it is an example and shows the form', () => {
    const ready = readyForRounds(spec('- first', '```\nmytool --all\n```'));
    expect(ready.refusal).toContain('is an example and is never run');
    expect(ready.refusal).toContain('Example (only the form, not part of this plan)');
    expect(ready.refusal).not.toContain('Copy these two sections');
    expect(ready.refusal).not.toContain('mytool');
  });

  test('an item with a comment on its line is left alone but its id is counted', () => {
    const shaped = shapeMakeSpec(spec('- G1: a <!-- note -->\n- b', '- run: bun test'));
    expect(shaped.markdown).toContain('- G1: a <!-- note -->\n- G2: b');
    expect(shaped.markdown).toContain('(proves G1, G2)');
    expect(readMakeSpec(shaped.markdown).ok).toBe(true);
  });
});

describe('shapeMakeSpec: the four cures of the second reading', () => {
  test('only a small letter continues the item above: a goal id, a command or a capital stays a line of its own', () => {
    const goals = shapeMakeSpec(spec('- G1: a\nG2: b', '- run: bun test'));
    expect(goals.markdown).toContain('- G1: a\n- G2: b');
    expect(checksOf(goals.markdown).goals.map(goal => goal.id)).toEqual(['G1', 'G2']);
    const checks = shapeMakeSpec(spec('- G1: a', '- run: x\nrun: y'));
    expect(checksOf(checks.markdown).checks.map(check => check.kind === 'run' && check.command)).toEqual(['x', 'y']);
    const second = shapeMakeSpec(spec('- G1: a', '- run: bun run lint\nrun: bun test'));
    expect(checksOf(second.markdown).checks.map(check => check.kind === 'run' && check.command)).toEqual([
      'bun run lint',
      'bun test',
    ]);
    const sentence = spec('1. first\n2. second\nA reviewer looks at it.', '- run: bun test');
    expect(readMakeSpec(shapeMakeSpec(sentence).markdown).ok).toBe(false);
  });

  test('a tool alone is a command only when it does a job alone; a sentence that says no is not read', () => {
    for (const sentence of [
      '- works under `bun` too',
      '- never run `bun install` here',
      '- do it without `bun test` running',
    ]) {
      const text = spec('- G1: a', sentence);
      expect(shapeMakeSpec(text).markdown).toBe(text);
    }
    const alone = spec('- G1: a', '- `tsc`');
    expect(shapeMakeSpec(alone).markdown).toBe(alone);
    expect(readMakeSpec(alone).ok).toBe(false);
  });

  test('the first word after the tool must be the sign', () => {
    for (const sentence of ['- make sure src/a.ts exists', '- make sure they run']) {
      const text = spec('- G1: a', sentence);
      expect(shapeMakeSpec(text).markdown).toBe(text);
    }
    expect(checksOf(shapeMakeSpec(spec('- G1: a', '- run: npx eslint src')).markdown).checks).toEqual([
      { kind: 'run', command: 'npx eslint src', proves: ['G1'] },
    ]);
  });

  test('a command merged with its repeat keeps both sentences under the line', () => {
    const shaped = shapeMakeSpec(spec('- G1: a', '- `bun test` passes\n- `bun test` still passes without errors'));
    expect(shaped.markdown).toContain(
      '- run: `bun test` (proves G1)\n  `bun test` passes\n  `bun test` still passes without errors',
    );
    expect(checksOf(shaped.markdown).checks).toEqual([{ kind: 'run', command: 'bun test', proves: ['G1'] }]);
  });
});

describe('shapeMakeSpec: the small points of the second reading', () => {
  test('goals and checks without a bullet get one', () => {
    const shaped = shapeMakeSpec(spec('G1: a\nG2: b', 'run: bun test'));
    expect(shaped.markdown).toContain('- G1: a\n- G2: b');
    expect(shaped.markdown).toContain('- run: bun test (proves G1, G2)');
    expect(readMakeSpec(shaped.markdown).ok).toBe(true);
  });

  test('the id of a goal written without a bullet is counted: the next goal is numbered after it', () => {
    const shaped = shapeMakeSpec(spec('G1: a\n- second', '- run: bun test'));
    expect(shaped.markdown).toContain('- G1: a\n- G2: second');
    expect(readMakeSpec(shaped.markdown).ok).toBe(true);
  });

  test('a path that ends in a dot is an argument, not the end of a sentence', () => {
    for (const command of ['go test ./...', 'eslint .', 'biome check .']) {
      const shaped = shapeMakeSpec(spec('- G1: a', `- run: ${command}`));
      expect(checksOf(shaped.markdown).checks).toEqual([{ kind: 'run', command, proves: ['G1'] }]);
    }
  });

  test('a loose proves put in the form says so in the history', () => {
    expect(shapeMakeSpec(spec('- G1: a', '- run: bun test, proves G1')).changes.join(' ')).toContain('as (proves ...)');
  });

  test('the block to copy leaves a lead-in line out and joins the lines of one paragraph', () => {
    const text = spec('It is done when:\n- first\n- second\n\nA sentence over\ntwo lines.', '- run: bun test');
    const refusal = readyForRounds(text).refusal ?? '';
    expect(refusal).toContain('<!-- It is done when: -->');
    expect(refusal).toContain('- G3: A sentence over two lines.');
  });

  test('a plan whose goals only are at fault does not talk about the command', () => {
    const only = readyForRounds(spec('- G1: a <!-- x -->\n- make sure G2 holds', '- run: bun test'));
    expect(only.refusal).toBeDefined();
    expect(only.refusal).not.toContain('only you know the command');
  });
});

describe('shapeMakeSpec: only "- run: <command>" is a command; every free form is refused with the form', () => {
  const never: readonly string[] = [
    '- `make deploy` is never run by a ferret',
    '- Kirin runs `make deploy` himself',
    '- check that `make clean` still removes only build files',
    '- `bun test` must fail before the change',
    '- `bun test` does not pass yet',
    '- `bun test` passes',
    '- npm run deploy by Kirin himself',
    '- npm run deploy, Kirin does that on Friday',
    '- bun test packages/x',
    'Never run this:\n\n```\nmake deploy\n```',
    '```\nmake deploy\n```',
    'Kirin runs this on Friday:\n\n```\nmake deploy\n```',
    '- `make deploy`\n  never run by a ferret',
    '- `make deploy`\n  - never run by a ferret',
    '- `make deploy`\nnever run by a ferret',
    '<!-- never run these -->\n- `make deploy`',
    '```\nnever run by a ferret\n```\n- `make deploy`',
  ];

  for (const built of never) {
    test(`${JSON.stringify(built)} is left as written, refused, and nothing to copy holds the command`, () => {
      const markdown = spec('- G1: a', built);
      expect(shapeMakeSpec(markdown).markdown).not.toContain('- run:');
      expect(readMakeSpec(shapeMakeSpec(markdown).markdown).ok).toBe(false);
      const refusal = readyForRounds(markdown).refusal ?? '';
      const runLines = refusal.split('\n').filter(line => line.trimStart().startsWith('- run:'));
      // The only run lines in the answer are the example of the form.
      expect(runLines.filter(line => !line.includes('packages/x'))).toEqual([]);
      expect(refusal).toContain('Example (only the form, not part of this plan)');
    });
  }

  test('the lead writes run: before the command, and it is his line whatever stands under it', () => {
    for (const line of ['bun test packages/x', 'bun install && bun test', 'cargo test --all', 'go test ./...']) {
      expect(checksOf(shapeMakeSpec(spec('- G1: a', `- run: ${line}`)).markdown).checks[0]).toMatchObject({
        kind: 'run',
        command: line,
      });
    }
    const detail = shapeMakeSpec(spec('- G1: a', '- run: bun test\n  Kirin reads the result on Friday'));
    expect(checksOf(detail.markdown).checks).toEqual([{ kind: 'run', command: 'bun test', proves: ['G1'] }]);
  });

  test('a run: line with ticks around only a part of it is never run: the reader refuses it', () => {
    for (const line of ['- run: `make deploy` is never run by a ferret (proves G1)', '- run: bun test `x` (proves G1)', '- run: `bun test` passes']) {
      const plan = spec('- G1: a', line);
      expect(readMakeSpec(plan).ok).toBe(false);
      expect(readMakeSpec(shapeMakeSpec(plan).markdown).ok).toBe(false);
    }
    expect(readMakeSpec(spec('- G1: a', '- run: `bun test` (proves G1)')).ok).toBe(true);
  });
});

describe('shapeMakeSpec: a run of more than 200 spaces is refused before any pattern reads the line (its speed is in the perf tier)', () => {
  test('150 spaces in a check line change none of its words', () => {
    const spaces = ' '.repeat(150);
    for (const line of [`- run: bun test${spaces}(proves G1)`, `- run: bun test${spaces}- proves${spaces}G1`]) {
      const shaped = shapeMakeSpec(spec('- G1: a', line));
      expect(checksOf(shaped.markdown).checks).toEqual([{ kind: 'run', command: 'bun test', proves: ['G1'] }]);
    }
  });

  test('201 spaces: the plan is left as written, the reader and the form refuse it in one sentence', () => {
    const plan = spec('- G1: a', `- run: bun test${' '.repeat(201)}x (proves G1)`);
    expect(shapeMakeSpec(plan)).toEqual({ markdown: plan, changes: [] });
    expect(readMakeSpec(plan)).toEqual({
      ok: false,
      error: ['a line holds more than 200 spaces or tabs in a row: take them out'],
    });
    expect(readyForRounds(plan).refusal).toBe('a line holds more than 200 spaces or tabs in a row: take them out');
  });

  test('201 blanks of any kind (non-breaking, wide, form feed) are refused like spaces', () => {
    for (const blank of ['\u00a0', '\u3000', '\f']) {
      const plan = spec('- G1: a', `- run: bun test${blank.repeat(201)}x (proves G1)`);
      expect(shapeMakeSpec(plan)).toEqual({ markdown: plan, changes: [] });
      expect(readMakeSpec(plan).ok).toBe(false);
    }
  });

  test('the command inside a line keeps its own spaces and its goals', () => {
    const shaped = shapeMakeSpec(spec('- G1: a', '- run: echo   two  spaces - proves G1'));
    expect(checksOf(shaped.markdown).checks).toEqual([{ kind: 'run', command: 'echo   two  spaces', proves: ['G1'] }]);
  });
});
