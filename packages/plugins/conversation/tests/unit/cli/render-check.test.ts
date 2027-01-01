/**
 * `fy render check <file|->` (r12 H6): the doccheck an agent can run on a message BEFORE sending it. Nothing runs it
 * automatically. It prints one `line N: message` per problem Durian's `check` finds plus the problems of every
 * `fy-render` fence, and exits 1 on any error, 0 otherwise.
 */
import { describe, expect, test } from 'bun:test';
import { holdFences } from '../../../app/hypermedia/held-fence-parse.ts';
import { MESSAGE_LIMITS } from '../../../app/hypermedia/limits.ts';
import { checkMessage, findingLine } from '../../../cli/reading/check.ts';
import { UNTRUSTED_LIMITS } from 'durian-markdown';
import { readingVerbs } from '../../../cli/reading/verbs.ts';

/** Durian's own hostile fixture, shipped inside the package (`fixtures/hostile/`): a fence that never closes. */
const HOSTILE_13 = await Bun.file(
  new URL('../fixtures/hostile/13-unclosed-fence.dh.md', import.meta.resolve('durian-markdown')),
).text();

const FENCE = '```';

const harness = (files: Record<string, string>) => {
  const out: string[] = [];
  const err: string[] = [];
  const read: string[] = [];
  const limits: (number | undefined)[] = [];
  const verbs = readingVerbs({
    client: { call: (async () => undefined) as never, subscribe: () => () => undefined },
    io: { out: (text: string) => void out.push(text), err: (text: string) => void err.push(text), isTty: false },
    // Like the shell's reader: with a limit it hands back no more than that many bytes of the file, a byte order mark
    // kept (`plugin-host.ts`: a bounded read counts the bytes it was asked for).
    readText: async (path: string, limit?: number) => {
      read.push(path);
      limits.push(limit);
      const text = files[path];
      if (text === undefined) throw new Error(`no such file: ${path}`);
      return limit === undefined
        ? text
        : new TextDecoder('utf-8', { ignoreBOM: true }).decode(new TextEncoder().encode(text).slice(0, limit));
    },
  } as never);
  const check = (args: string[]) => verbs['render check']({ args, options: {} } as never);
  return { check, out, err, read, limits };
};

describe('fy render check', () => {
  test('Durian hostile/13 (a fence that never closes) exits 1 printing `line N:`', async () => {
    const { check, out } = harness({ 'hostile-13.md': HOSTILE_13 });
    expect(await check(['hostile-13.md'])).toBe(1);
    const printed = out.join('');
    expect(printed).toMatch(/^line \d+: /mu);
    expect(printed).toContain('line 8: a code fence is never closed');
  });

  test('a clean message exits 0 and says so', async () => {
    const { check, out, err } = harness({
      'ok.md': `# Plan\n\nRun it:\n\n${FENCE}terminal\n$ fy status\n${FENCE}\n\nSee @src/api.ts and &F12.\n`,
    });
    expect(await check(['ok.md'])).toBe(0);
    expect(out.join('')).toContain('no problems');
    expect(err.join('')).toBe('');
  });

  test('`-` reads standard input through the shell, and a missing argument is a usage error', async () => {
    const { check, read, err } = harness({ '-': `${FENCE}fy-render\ntype: mermaid\n---\nflowchart TB\n${FENCE}\n` });
    expect(await check(['-'])).toBe(1);
    expect(read).toEqual(['-']);
    expect(await check([])).toBe(2);
    expect(err.join('')).toContain('fy render check <file|->');
  });

  test('a file that cannot be read is a usage error (2), never "problems found" (1)', async () => {
    const { check, err } = harness({});
    expect(await check(['nope.md'])).toBe(2);
    expect(err.join('')).toContain('nope.md');
  });

  test('the check reads a message with the size cap the app reads it with (one number, two halves)', () => {
    const cap = MESSAGE_LIMITS.maxInputBytes;
    expect(checkMessage('a'.repeat(cap))).toEqual([]);
    const over = checkMessage('a'.repeat(cap + 1));
    expect(over).toHaveLength(1);
    expect(over[0]?.level).toBe('error');
  });

  test('a front matter block is Markdown the reader sees, so it is not a problem (chat has none)', () => {
    expect(checkMessage('---\nk: v\n---\n\nhello\n')).toEqual([]);
  });
});

describe('fy render check: fy-render fences (our host block)', () => {
  const block = (...lines: string[]) => [`${FENCE}fy-render`, ...lines, FENCE].join('\n');

  test('a good block draws no problem', () => {
    expect(checkMessage(block('type: mermaid', 'alt: Request flow', '---', 'flowchart TB', '  A --> B'))).toEqual([]);
  });

  test('a block with no alt says which line and why: it would render as a plain code fence', () => {
    const text = `Intro\n\n${block('type: mermaid', '---', 'flowchart TB')}\n`;
    const found = checkMessage(text);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ line: 3, level: 'error' });
    expect(found[0]?.message).toContain('Missing required alt header');
    expect(findingLine(found[0] as never)).toMatch(/^line 3: /u);
  });

  test('a missing --- boundary, an unknown type and an oversize payload are each an error on the fence', () => {
    expect(checkMessage(block('type: mermaid', 'alt: x', 'flowchart TB'))[0]?.message).toContain('--- boundary');
    expect(checkMessage(block('type: hologram', 'alt: x', '---', 'x'))[0]?.message).toContain('Unknown fy-render type');
    const huge = 'A'.repeat(20_001);
    expect(checkMessage(block('type: mermaid', 'alt: x', '---', huge))[0]?.message).toContain('20,000');
  });

  test('an svg that carries a script is refused with the sink’s own reason', () => {
    const found = checkMessage(block('type: svg', 'alt: x', '---', '<svg viewBox="0 0 1 1"><script>1</script></svg>'));
    expect(found).toHaveLength(1);
    expect(found[0]?.level).toBe('error');
  });

  test('an info string with attributes is plain code, said as a warning that does not fail the check', () => {
    const found = checkMessage(`${FENCE}fy-render notes\ntype: mermaid\n${FENCE}\n`);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ line: 1, level: 'warn' });
    expect(found[0]?.message).toContain('plain code');
  });

  test('a fence inside another fence is an example, not a block', () => {
    const text = `\`\`\`\`markdown\n${block('type: mermaid', '---', 'x')}\n\`\`\`\`\n`;
    expect(checkMessage(text)).toEqual([]);
  });

  test('the same missing-alt block is reported on the same line whatever the line ending (LF, CRLF, bare CR)', () => {
    const lines = ['intro', '', `${FENCE}fy-render`, 'type: mermaid', '---', 'flowchart TB', FENCE, ''];
    const found = (eol: string) => checkMessage(lines.join(eol)).map(each => ({ line: each.line, level: each.level }));
    expect(found('\n')).toEqual([{ line: 3, level: 'error' }]);
    expect(found('\r\n')).toEqual([{ line: 3, level: 'error' }]);
    expect(found('\r')).toEqual([{ line: 3, level: 'error' }]);
  });

  test('warnings alone leave the exit code 0 and are still printed', async () => {
    const { check, out } = harness({ 'w.md': `${FENCE}fy-render notes\nx\n${FENCE}\n` });
    expect(await check(['w.md'])).toBe(0);
    expect(out.join('')).toContain('line 1: warning:');
  });
});

describe('fy render check: parts the app does not draw, and the parts it does', () => {
  test('a codewalk fence is a warning: the app shows it as code', () => {
    for (const word of ['codewalk']) {
      const text = `Intro\n\n${FENCE}${word}\nkind: bar\n${FENCE}\n`;
      // The app really holds this fence as code (the two halves agree on the words).
      expect(holdFences(text)).not.toBe(text);
      const found = checkMessage(text).filter(each => each.message.includes(`a ${word} fence`));
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ line: 3, level: 'warn' });
      expect(found[0]?.message).toContain('shown as plain code');
    }
  });

  test('a closed codewalk fence makes the CLI exit 0 with the warning: the app shows it as code, never as a failure', async () => {
    for (const word of ['codewalk']) {
      const { check, out } = harness({ 'held.md': `Intro\n\n${FENCE}${word}\nkind: bar\n${FENCE}\n` });
      expect(await check(['held.md'])).toBe(0);
      const printed = out.join('');
      expect(printed).toContain(`line 3: warning: a ${word} fence is not drawn by the app`);
      expect(printed).not.toMatch(/^line \d+: (?!warning)/mu);
    }
  });

  test('an UNCLOSED codewalk fence keeps the missing-closing-fence error: the CLI exits 1', async () => {
    // Only a closed held part is suppressed; a fence with no closing delimiter is a broken message whatever its word is.
    for (const word of ['codewalk']) {
      const { check, out } = harness({ 'open.md': `Intro\n\n${FENCE}${word}\nkind: bar\n` });
      expect(await check(['open.md'])).toBe(1);
      const printed = out.join('');
      expect(printed).toContain('a code fence is never closed');
      expect(printed).toContain(`line 3: warning: a ${word} fence is not drawn by the app`);
    }
    // The same fence, closed, is the warning alone.
    const closed = harness({ 'closed.md': `Intro\n\n${FENCE}codewalk\nkind: bar\n${FENCE}\n` });
    expect(await closed.check(['closed.md'])).toBe(0);
  });

  test('a held fence does not hide a real error elsewhere in the message', async () => {
    const text = `${FENCE}codewalk\nkind: bar\n${FENCE}\n\n${FENCE}fy-render\ntype: mermaid\n---\nflowchart TB\n${FENCE}\n`;
    const { check } = harness({ 'both.md': text });
    expect(await check(['both.md'])).toBe(1);
  });

  test('a codewalk fence inside a tab is found too, on its own line', () => {
    const text = [':::tabs', '#### A', `${FENCE}codewalk`, 'kind: bar', FENCE, '#### B', 'x', ':::'].join('\n');
    expect(checkMessage(text).filter(each => each.message.includes('a codewalk fence'))).toMatchObject([{ line: 3 }]);
  });
});

describe('fy render check: a cited list of references', () => {
  const list = (count: number): string =>
    [
      'As shown [@r1].',
      '',
      `${'`'.repeat(3)}references`,
      ...Array.from({ length: count }, (_, at) =>
        [
          `- id: r${String(at + 1)}`,
          '  author: Smith, Jane; Lee, Kim',
          '  title: A study of marks',
          '  in: Journal of Studies',
          '  year: 2020',
          '  volume: 4',
          '  pages: 10-20',
          '  publisher: Example Press',
          '  doi: 10.1234/jbs.2020.4',
        ].join('\n'),
      ),
      '`'.repeat(3),
    ].join('\n');

  test('a long list the app draws is no error here', () => {
    expect(checkMessage(list(90)).filter(({ level }) => level === 'error')).toEqual([]);
  });

  test('a list the app shows as code is not read as one, and our own fence word is in no finding', () => {
    const said = checkMessage(
      [list(2).replace('[@r1]', 'here'), '', `${'`'.repeat(3)}diff`, '- never closed'].join('\n'),
    );
    expect(JSON.stringify(said)).not.toContain('fy-as-code');
  });
});

describe('fy render check: a mermaid diagram’s steps', () => {
  // The pinned parser reads `%% @step <title>` as a step (two make a stepped diagram); a bare `@step` line is one frame.
  test('a bare @step inside a mermaid fence is a warning that names the real marker; `%% @step` is clean', async () => {
    const bare = `${FENCE}mermaid\nflowchart LR\n@step First\n  A --> B\n@step Second\n  B --> C\n${FENCE}\n`;
    const found = checkMessage(bare).filter(each => each.message.includes('@step'));
    expect(found.map(each => each.line)).toEqual([3, 5]);
    expect(found[0]).toMatchObject({ level: 'warn' });
    expect(found[0]?.message).toContain('%% @step');
    const { check, out } = harness({ 'bare.md': bare });
    expect(await check(['bare.md'])).toBe(0);
    expect(out.join('')).toContain('line 3: warning:');
    const marked = `${FENCE}mermaid\nflowchart LR\n%% @step First\n  A --> B\n%% @step Second\n  B --> C\n${FENCE}\n`;
    expect(checkMessage(marked)).toEqual([]);
  });

  test('a bare @step in an animation or a terminal is the right marker and is left alone', () => {
    for (const part of ['animation', 'terminal'])
      expect(
        checkMessage(`${FENCE}${part}\n@step One\n$ ls\n@step Two\n${FENCE}\n`).filter(each =>
          each.message.includes('@step'),
        ),
      ).toEqual([]);
  });
});

describe('fy render check: a .dh.md file', () => {
  const terminal = `${FENCE}terminal\n$ bun test\n12 pass\n${FENCE}\n`;
  const picture = `${FENCE}fy-render\ntype: svg\nalt: A dot\n---\n<svg viewBox="0 0 1 1"><circle r="1"/></svg>\n${FENCE}\n`;
  const checked = async (path: string, text: string) => {
    const { check, out } = harness({ [path]: text });
    return { code: await check([path]), lines: out.join('').trim().split('\n') };
  };

  test('with a part it is clean, whatever the case of its ending', async () => {
    for (const path of ['docs/run.dh.md', 'docs/RUN.DH.MD'])
      expect(await checked(path, `# Run\n\n${terminal}`)).toEqual({ code: 0, lines: ['no problems found'] });
  });

  test('a mermaid diagram alone is a part: the file is clean', async () => {
    const diagram = `${FENCE}mermaid\nflowchart TB\n  A --> B\n${FENCE}\n`;
    expect(await checked('flow.dh.md', `# Flow\n\n${diagram}`)).toEqual({ code: 0, lines: ['no problems found'] });
  });

  test('an fy-render block is a problem on its line, a good one too; in a message the same block is fine', async () => {
    const text = `# Run\n\n${terminal}\n${picture}`;
    expect(await checked('run.dh.md', text)).toEqual({
      code: 1,
      lines: [
        'line 8: an fy-render block in a file is shown as code; keep it for a chat message or a page (a topic, an agenda item, a design)',
      ],
    });
    expect(await checked('message.md', text)).toEqual({ code: 0, lines: ['no problems found'] });
    expect(await checked('-', text)).toEqual({ code: 0, lines: ['no problems found'] });
  });

  test('with no part it should be a plain .md, and a plain .md with none is fine', async () => {
    const found = await checked('plain.dh.md', '# Plain\n\nOnly words.\n');
    expect(found.code).toBe(1);
    expect(found.lines).toHaveLength(1);
    expect(found.lines[0]).toMatch(/^line 1: .*no part.*name it \.md/u);
    expect(await checked('plain.md', '# Plain\n\nOnly words.\n')).toEqual({ code: 0, lines: ['no problems found'] });
  });

  test('a chart is checked by the rules of its format, in a file as in a message', async () => {
    const chart = (...body: readonly string[]): string => `${[`${FENCE}chart`, ...body, FENCE].join('\n')}\n`;
    const good = chart('kind: bar', 'x: [a, b]', 'series:', '  - { name: s, data: [1, 2] }');
    expect(await checked('numbers.dh.md', `# Numbers\n\n${good}`)).toEqual({ code: 0, lines: ['no problems found'] });
    expect(checkMessage(good)).toEqual([]);
    expect((await checked('numbers.dh.md', `# Numbers\n\n${chart('kind: bar')}`)).code).toBe(1);
  });

  test('a chart and an animation are held to Durian’s own caps for text nobody reviewed, as the app holds them', async () => {
    const block = (word: string, body: readonly string[]): string =>
      `${[`${FENCE}${word}`, ...body, FENCE].join('\n')}\n`;
    const steps = (count: number): string =>
      block('animation', [
        'box a "a"',
        '@start Still.',
        ...Array.from({ length: count }, (_, at) => `@step ${String(at)}.\nhighlight a`),
      ]);
    // One as long as that is told to say itself in fewer words for an agent, and is not refused.
    expect(checkMessage(steps(UNTRUSTED_LIMITS.maxAnimSteps)).filter(each => /the limit is \d/u.test(each.message))).toEqual([]);
    expect(checkMessage(steps(UNTRUSTED_LIMITS.maxAnimSteps + 1))[0]?.message).toContain('the limit is 200');
    const lines = (count: number): string =>
      block('chart', [
        'kind: line',
        'let:',
        '  a: range(1,1000)',
        'x: a',
        'series:',
        ...Array.from({ length: count }, (_, at) => `  - { name: s${String(at)}, data: a }`),
      ]);
    // The places along its foot count as values too.
    expect(checkMessage(lines(UNTRUSTED_LIMITS.maxChartPoints / 1_000 - 1))).toEqual([]);
    expect(checkMessage(lines(UNTRUSTED_LIMITS.maxChartPoints / 1_000))[0]?.message).toContain('the limit is 5,000');
  });

  test('past the cap it says it was not checked, not that the file is shown as text', async () => {
    const found = await checked('big.dh.md', 'a'.repeat(MESSAGE_LIMITS.maxInputBytes + 1));
    expect(found).toEqual({ code: 1, lines: ['line 1: the file is over 300,000 bytes, so it is too long to check'] });
  });
});

describe('fy render check: input bounds', () => {
  const cap = MESSAGE_LIMITS.maxInputBytes;
  const badBlock = `${FENCE}fy-render\ntype: mermaid\n---\nflowchart TB\n${FENCE}\n`;

  test('a file and standard input are both read with a bound of one byte past the cap, never whole', async () => {
    const { check, limits } = harness({ 'a.md': 'hello\n', '-': 'hello\n' });
    await check(['a.md']);
    await check(['-']);
    expect(limits).toEqual([cap + 1, cap + 1]);
  });

  test('a message past the cap answers with the size finding alone: no host scan reports a second problem', () => {
    const found = checkMessage(`${badBlock}${'a'.repeat(cap)}`);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ level: 'error' });
    expect(found[0]?.message).toContain('300,000');
  });

  test('an over-cap file exits 1 with the one size line, even though only the bounded prefix was read', async () => {
    const { check, out } = harness({ 'big.md': `${badBlock}${'a'.repeat(cap * 2)}` });
    expect(await check(['big.md'])).toBe(1);
    const lines = out.join('').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^line 1: .*300,000/u);
  });

  test('a message exactly at the cap is still read and scanned', () => {
    const text = `${badBlock}${'a'.repeat(cap - badBlock.length)}`;
    expect(new TextEncoder().encode(text).length).toBe(cap);
    expect(checkMessage(text).map(found => found.message)).toEqual([expect.stringContaining('alt')]);
  });

  describe('a byte order mark (2312 L138)', () => {
    const BOM = '\u{feff}';
    const noAlt = `${FENCE}fy-render\ntype: mermaid\n---\nflowchart TB\n${FENCE}\n`;

    test('a small BOM-prefixed message whose first fence has no alt is reported on line 1, like the same text without it', () => {
      const plain = checkMessage(noAlt).map(found => ({ line: found.line, level: found.level }));
      expect(plain).toEqual([{ line: 1, level: 'error' }]);
      const marked = checkMessage(`${BOM}${noAlt}`);
      expect(marked.map(found => ({ line: found.line, level: found.level }))).toEqual(plain);
      expect(marked[0]?.message).toContain('Missing required alt header');
    });

    test('a BOM-prefixed file exits 1 and names the problem; it never answers "no problems found"', async () => {
      const { check, out } = harness({ 'bom.md': `${BOM}${noAlt}` });
      expect(await check(['bom.md'])).toBe(1);
      expect(out.join('')).toMatch(/^line 1: .*alt/u);
    });

    test('the cap counts the bytes read, the mark included: cap-2 characters behind a mark are cap+1 bytes', () => {
      const found = checkMessage(`${BOM}${'a'.repeat(cap - 2)}`);
      expect(found).toHaveLength(1);
      expect(found[0]?.message).toContain('300,000');
      // One byte less and it is read (and clean).
      expect(checkMessage(`${BOM}${'a'.repeat(cap - 3)}`)).toEqual([]);
    });

    test('only ONE leading mark is dropped: a second one is text, and no fence is found behind it', () => {
      expect(checkMessage(`${BOM}${BOM}${noAlt}`)).toEqual([]);
    });
  });
});

describe('fy render check: terminal-safe output', () => {
  // Written as escapes in a string so no invisible character sits in this source.
  const CONTROL = new RegExp(
    '[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069\\ufeff]',
    'u',
  );

  test('control bytes from the message never reach the terminal: they are shown as escapes', async () => {
    const hostile = `${FENCE}fy-render \u001b]0;pwned\u0007 \u001b[2J\u009b31m ‮\n---\n${FENCE}\n`;
    const { check, out } = harness({ 'h.md': hostile });
    await check(['h.md']);
    const printed = out.join('').replace(/\n$/u, '');
    expect(CONTROL.test(printed)).toBe(false);
    expect(printed).toContain('\\u{1b}');
  });

  test('a finding message is bounded: a long info string is clipped with an ellipsis', () => {
    const line = findingLine({ line: 1, level: 'warn', message: `x${'y'.repeat(5_000)}` });
    expect(line.length).toBeLessThan(400);
    expect(line.endsWith('…')).toBe(true);
  });

  test('a path with control bytes is escaped in the cannot-read error, which stays one short line', async () => {
    const { check, err } = harness({});
    expect(await check([`bad\u001b[2Jname${'z'.repeat(2_000)}`])).toBe(2);
    const said = err.join('');
    expect(CONTROL.test(said.replace(/\n$/u, ''))).toBe(false);
    expect(said).toContain('\\u{1b}');
    expect(said.length).toBeLessThan(400);
  });
});
