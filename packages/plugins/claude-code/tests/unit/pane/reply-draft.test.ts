import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseClaudeReply } from '../../../daemon/lib/pane/reply-draft.ts';

/** Real captures of Claude Code 2.1.327 (110 columns) streaming a fake model's reply, saved as `capture-pane -p -S -400`. */
const pane = (name: string): string =>
  readFileSync(join(import.meta.dirname, '../../fixtures/reply-draft', `${name}.txt`), 'utf8');
const COLUMNS = 110;

const FINAL = [
  '<voice>Here is the first spoken line.</voice>',
  '',
  'Here is the opening paragraph of the reply, which is long enough that the terminal has to wrap it onto more than one row of the screen, so we can prove that the wraps are joined again into one paragraph.',
  '',
  'Things to know:',
  '- first list item that is also fairly long so that it wraps around the edge of the pane when it is drawn',
  '- second item',
  '- third item',
  '',
  'const answer = 42;',
  'console.log(answer);',
  '',
  // The model put a newline here, but the row above is full: where the TUI would have wrapped anyway, a newline reads as a wrap.
  'Closing paragraph with a final thought that again is long enough to wrap at least once in the terminal pane. <voice>And this is the last spoken line.</voice>',
].join('\n');

describe('the reply Claude Code is painting', () => {
  it('reads the finished reply whole: wraps re-joined, paragraphs, list and code rows kept as rows', () => {
    expect(parseClaudeReply(pane('finished'), COLUMNS)).toBe(FINAL);
  });

  it('reads the first line, the first paragraph and a mid-stream frame as the front of the same reply', () => {
    expect(parseClaudeReply(pane('first-line'), COLUMNS)).toBe('<voice>Here is the first spoken line.</voice>');
    const paragraph = parseClaudeReply(pane('first-paragraph'), COLUMNS) as string;
    expect(paragraph).toBe(FINAL.split('\n').slice(0, 3).join('\n'));
    const mid = parseClaudeReply(pane('mid-stream'), COLUMNS) as string;
    expect(FINAL.startsWith(mid)).toBe(true);
    expect(mid.endsWith('- third item')).toBe(true);
  });

  it('reads the block BEFORE a tool call the model made as nothing once the tool is the last thing drawn', () => {
    expect(parseClaudeReply(pane('tool-running'), COLUMNS)).toBeUndefined();
    expect(parseClaudeReply(pane('tool-done-no-text-yet'), COLUMNS)).toBeUndefined();
  });

  it('reads nothing from a screen with no composer, no assistant block after the last prompt, or only a bare marker', () => {
    expect(parseClaudeReply('', COLUMNS)).toBeUndefined();
    expect(parseClaudeReply('● words\nno composer here', COLUMNS)).toBeUndefined();
    const rule = '─'.repeat(40);
    const composer = `${rule}\n❯ \n${rule}\n  ⏸ manual mode on · esc to interrupt`;
    expect(parseClaudeReply(`❯ hello\n\n${composer}`, COLUMNS)).toBeUndefined();
    expect(parseClaudeReply(`● old reply\n\n❯ new prompt\n\n✻ Thinking…\n\n${composer}`, COLUMNS)).toBeUndefined();
    expect(parseClaudeReply(`❯ hello\n\n●\n\n${composer}`, COLUMNS)).toBeUndefined();
    expect(parseClaudeReply(`❯ hello\n\n● ***\n\n${composer}`, COLUMNS)).toBeUndefined();
    // Two flush rules that hold no prompt row between them are not a composer.
    expect(parseClaudeReply(`❯ hello\n\n● words\n${rule}\n${rule}`, COLUMNS)).toBeUndefined();
  });

  it('keeps the words before a tool heading whose result is not drawn yet, and reads a macOS marker and a CRLF capture', () => {
    const rule = '─'.repeat(40);
    const composer = `${rule}\n❯ \n${rule}\n  ⏸ esc to interrupt`;
    const screen = `❯ go\r\n\r\n⏺ Let me look around.\r\n\r\n  Bash(ls -la)\r\n\r\n${composer}`;
    expect(parseClaudeReply(screen, COLUMNS)).toBe('Let me look around.');
    expect(parseClaudeReply(`❯ go\n\n● Let me look.\n\n  Bash(ls)\n\n${composer}`, COLUMNS)).toBe('Let me look.');
    expect(
      parseClaudeReply(`❯ go\n\n● an MCP call\n\n  ferretry - agenda_add (MCP)(title: x)\n\n${composer}`, COLUMNS),
    ).toBe('an MCP call');
  });

  it('reads a block that started above the scrollback window (no user prompt in sight) and a row indented one space', () => {
    const rule = '─'.repeat(40);
    const composer = `${rule}\n❯ \n${rule}`;
    expect(parseClaudeReply(`● the tail\n  of a long reply\n\n${composer}`, COLUMNS)).toBe('the tail\nof a long reply');
    expect(parseClaudeReply(`❯ go\n\n● first\n second row\n\n${composer}`, COLUMNS)).toBe('first\nsecond row');
  });

  it('a block over several paragraphs keeps a single blank row between them', () => {
    const rule = '─'.repeat(40);
    const composer = `${rule}\n❯ \n${rule}`;
    expect(parseClaudeReply(`❯ go\n\n● one\n\n\n  two\n\n${composer}`, COLUMNS)).toBe('one\n\ntwo');
  });

  it('reads a tool group as work: running, collapsed, and a call whose heading wraps (real 2.1.327 captures)', () => {
    // A live group (`Searching for 2 patterns, reading 3 files… (ctrl+o to expand)` with its `⎿` row).
    expect(parseClaudeReply(pane('tool-group-running'), COLUMNS)).toBeUndefined();
    // A running Bash call whose command wraps over three rows under a `Waiting · 7s` status: the words before it are finished.
    expect(parseClaudeReply(pane('bash-waiting-wrapped'), COLUMNS)).toBeUndefined();
    // The group collapsed (`Searched for … (ctrl+o to expand)`, no `⎿`), then the reply that follows it: only the reply.
    const collapsed = parseClaudeReply(pane('tool-group-collapsed'), COLUMNS) as string;
    expect(collapsed.startsWith('Here is the final answer after the tool work')).toBe(true);
    expect(collapsed).not.toContain('Searched for');
  });

  it('does not return a collapsed group that is the last thing drawn (the real capture with the reply rows cut off)', () => {
    const lines = pane('tool-group-collapsed').split('\n');
    const reply = lines.findIndex(line => line.startsWith('● Here is the final answer'));
    const status = lines.findIndex((line, index) => index > reply && /^[^\s●]/u.test(line));
    const cut = [...lines.slice(0, reply), '', ...lines.slice(status)].join('\n');
    expect(cut).toContain('Searched for 2 patterns, read 3 files');
    // The last block is "Let me look around first." with the group as its second paragraph.
    expect(parseClaudeReply(cut, COLUMNS)).toBe('Let me look around first.');
  });

  it('reads status and heading rows with no result row as tool rows, and a sentence that looks like one as words', () => {
    const rule = '─'.repeat(40);
    const composer = `${rule}\n❯ \n${rule}`;
    const of = (...block: string[]) =>
      parseClaudeReply(`❯ go\n\n● Words first.\n\n${block.join('\n')}\n\n${composer}`, COLUMNS);
    expect(of('  Calling deploy… (ctrl+o to expand)')).toBe('Words first.');
    expect(of('  Searched for 2 patterns, read 3 files (ctrl+o to expand)')).toBe('Words first.');
    expect(of('  Bash(cd /some/very/long/path/that/wraps && ls -la /another/long/path/that/goes', '  on and on)')).toBe(
      'Words first.',
    );
    expect(of('  ferretry - agenda_add (MCP)(title: a very long title that', '  wraps)')).toBe('Words first.');
    expect(of('  Waiting · 4s')).toBe('Words first.');
    expect(of('  Reading 2 files…')).toBe('Words first.');
    // Words are kept: a status verb in a sentence (a row that BEGINS like a call is a tool row, tested below).
    expect(of('  Reading the logs showed the cause.')).toBe('Words first.\n\nReading the logs showed the cause.');
  });
});

/** Claude Code 2.1.353 (110 columns) painting tool calls whose display name has a space (`Web Search(`): see `docs/reply-streaming.md`. */
describe('a tool heading is never the reply, whatever its display name', () => {
  const rule = '─'.repeat(40);
  const composer = `${rule}\n❯ \n${rule}`;
  const of = (...block: string[]) => parseClaudeReply(`❯ go\n\n${block.join('\n')}\n\n${composer}`, COLUMNS);

  it('the two owner lines (a Web Search heading cut before its closing parenthesis) are not a draft', () => {
    expect(
      of('● Web Search("used EPYC 9554 OR 9534 OR 9654 price 2026 eBay Genoa 64 core motherboard DDR5 RDIMM cost home'),
    ).toBeUndefined();
    expect(of('● Web Search("Claude Opus 5.5 vs Sonnet 5.5 vs Haiku 5.5 output speed tokens p')).toBeUndefined();
  });

  it('reads the real captures of a Web Search call as no draft, wrapped, group running or collapsed', () => {
    expect(parseClaudeReply(pane('web-search-wrapped'), COLUMNS)).toBeUndefined();
    expect(parseClaudeReply(pane('web-search-wrapped-marker-off'), COLUMNS)).toBeUndefined();
    expect(parseClaudeReply(pane('web-search-four-running'), COLUMNS)).toBeUndefined();
    expect(parseClaudeReply(pane('web-search-after-words'), COLUMNS)).toBeUndefined();
    expect(parseClaudeReply(pane('tools-mixed-running'), COLUMNS)).toBeUndefined();
    expect(parseClaudeReply(pane('tools-mixed-group-done'), COLUMNS)).toBeUndefined();
  });

  it('keeps only the words above a heading whose marker is blinked off (it then reads as a row of the words block)', () => {
    expect(parseClaudeReply(pane('web-search-after-words-marker-off'), COLUMNS)).toBe(
      "I'll search the web for current used EPYC pricing and then compare it with the Opus, Sonnet and Haiku speeds.",
    );
  });

  it('skips every heading form: spaced names, other tools, MCP, wrapped, closed, cut, and a collapsed group row', () => {
    const forms = [
      ['  Web Search("abc")'],
      ['  Web Search("abc', '              def")'],
      ['  Web Fetch(https://example.com/a)'],
      [
        '  Fetch(http://10.255.255.1/some/very/long/path/that/goes/on/and/on/for/a/while/to/force/the/row/to/wrap/aroun',
        '       d/the/edge)',
      ],
      ['  Read Notebook(a.ipynb)'],
      ['  Agent(Explore the repo)'],
      ['  Update(src/a.ts)'],
      ['  Search(pattern: "x", path: "y")'],
      ['  my server - do the thing (MCP)(query: a long', '       query that wraps)'],
      ['  Searching for 2 patterns, reading 1 file, running 1 shell command · 2s…'],
      ['  Searched for 2 patterns, read 1 file, ran 1 shell command · 3 failed'],
      ['  Searched for 2 patterns, read 3 files'],
    ];
    for (const form of forms) {
      expect(of('● Words first.', '', ...form)).toBe('Words first.');
      expect(of('● Words first.', ...form)).toBe('Words first.');
      expect(of(`● ${form.join('\n').trimStart()}`)).toBeUndefined();
    }
  });

  it('keeps real prose that only contains parentheses as words', () => {
    expect(of('● See (1) below.')).toBe('See (1) below.');
    expect(of('● Words first.', '', '  See (1) below for the details.', '  Note (a) and (b) both hold.')).toBe(
      'Words first.\n\nSee (1) below for the details.\nNote (a) and (b) both hold.',
    );
    expect(of('● The Web Search tool (the one with the query) found nothing.')).toBe(
      'The Web Search tool (the one with the query) found nothing.',
    );
    expect(of('● Read the docs (see below) for more.')).toBe('Read the docs (see below) for more.');
    expect(of('● Searched for the answer in the docs and found it.')).toBe(
      'Searched for the answer in the docs and found it.',
    );
  });
});

/** Review round 1 of the tool-heading fix: a `)` inside a quoted argument, and prose that only looks like a status row. */
describe('a heading is read by its quotes, and only the measured status forms are dropped', () => {
  const rule = '─'.repeat(40);
  const composer = `${rule}\n❯ \n${rule}`;
  const of = (...block: string[]) => parseClaudeReply(`❯ go\n\n${block.join('\n')}\n\n${composer}`, COLUMNS);

  it('a closing parenthesis inside a quoted argument does not end the heading', () => {
    expect(of('● Web Search("What does ) mean', '              in a regex)")')).toBeUndefined();
    expect(of('● Words first.', '  Web Search("What does ) mean', '              in a regex")')).toBe('Words first.');
    expect(of('● Words first.', '', '  Bash(echo ")" && echo "a', '        b")')).toBe('Words first.');
  });

  it('a plain sentence is words, whatever its shape: a count, a verb, a trailing ellipsis', () => {
    expect(of('● Found 3 viable options', '', '  The first one is the cheapest.')).toBe(
      'Found 3 viable options\n\nThe first one is the cheapest.',
    );
    expect(of('● Found 3 viable options for the build:', '  - one', '  - two')).toBe(
      'Found 3 viable options for the build:\n- one\n- two',
    );
    expect(of('● Reading the config carefully…')).toBe('Reading the config carefully…');
    expect(of('● Waiting for the build to finish…')).toBe('Waiting for the build to finish…');
    expect(of('● Running 3 tests took 2s…')).toBe('Running 3 tests took 2s…');
    expect(of('● Read 3 chapters yesterday, wrote 2 pages')).toBe('Read 3 chapters yesterday, wrote 2 pages');
  });

  it('text after a status or group row is kept', () => {
    expect(of('● Words first.', '  Reading 2 files…', '  And then the answer.')).toBe(
      'Words first.\nAnd then the answer.',
    );
    expect(of('● Words first.', '', '  Searched for 2 patterns, read 1 file', '', '  Then the answer.')).toBe(
      'Words first.\n\nThen the answer.',
    );
    expect(of('● Words first.', '', '  Waiting · 7s', '', '  Then the answer.')).toBe(
      'Words first.\n\nThen the answer.',
    );
  });
});

/** Review round 2: a tool block is read whole by how it OPENS, never by tracking its parentheses and quotes. */
describe('a block that opens like a tool call is a tool block, however it wraps and whatever quotes it holds', () => {
  const rule = '─'.repeat(40);
  const composer = `${rule}\n❯ \n${rule}`;
  const of = (...block: string[]) => parseClaudeReply(`❯ go\n\n${block.join('\n')}\n\n${composer}`, COLUMNS);

  it('an escaped quote before a parenthesis is no draft', () => {
    expect(of('● Web Search("What does \\") mean', '              in a regex")')).toBeUndefined();
    expect(of('● Words first.', '', '  Web Search("What does \\") mean', '              in a regex")')).toBe(
      'Words first.',
    );
  });

  it('a single-quoted parenthesis before a wrap is no draft', () => {
    expect(of("● Bash(printf '%s' ')' && echo", '       done)')).toBeUndefined();
    expect(of('● Words first.', '', "  Bash(printf '%s' ')' && echo", '       done)')).toBe('Words first.');
  });

  it('a block that begins like a call (prose or not) shows no draft; one that only contains a call stays words', () => {
    expect(of('● String(value) handles a literal " correctly.')).toBeUndefined();
    expect(of('● Words first.', '', '● String(value) handles a literal " correctly.')).toBeUndefined();
    expect(of('● It uses String(value), which handles a literal " correctly.')).toBe(
      'It uses String(value), which handles a literal " correctly.',
    );
  });

  it('a call-shaped row after the words ends them, closed or not', () => {
    expect(of('● Words first.', '', '  Foo(bar) returns the value of the call', '  (see the docs).')).toBe(
      'Words first.',
    );
  });

  it('a live group row with its timer after the ellipsis is a status row, not words', () => {
    expect(of('● Searching for 2 patterns… · 2s…')).toBeUndefined();
    expect(of('● Words first.', '', '  Searching for 2 patterns, reading 1 file… · 12s…', '  And the answer.')).toBe(
      'Words first.\n\nAnd the answer.',
    );
  });
});

/**
 * THE OWNER'S FLICKER (2026-12-22): Claude Code 2.1.353 heads a running call with the call's own description (`Listing project
 * directory · 2s` over `⎿  $ ls -la`) and blinks its marker about every 0.6 s. Six real frames of one call, in order, 120
 * columns; and two real frames, 64 columns, with a notice of Claude's own right above the composer.
 */
describe('a running call headed by its own description', () => {
  const rule = '─'.repeat(40);
  const composer = `${rule}\n❯ \n${rule}`;
  const of = (...block: string[]) => parseClaudeReply(`❯ go\n\n${block.join('\n')}\n\n${composer}`, COLUMNS);
  const BLINK = [
    'described-call-1-marker-on',
    'described-call-2-marker-off',
    'described-call-3-marker-on',
    'described-call-4-marker-off',
    'described-call-5-timer-marker-on',
    'described-call-6-timer-marker-off',
  ];

  it('shows and takes away nothing while its marker blinks', () => {
    const shown = BLINK.map(name => parseClaudeReply(pane(name), 120));
    const changes = shown.filter((text, index) => index > 0 && text !== shown[index - 1]).length;
    expect({ changes, shown }).toEqual({ changes: 0, shown: BLINK.map(() => undefined) });
  });

  it('is never words, alone or under the words before it, with one row of description or several', () => {
    expect(of('● Listing project directory · 2s', '  ⎿  $ ls -la')).toBeUndefined();
    expect(of('● Words first.', '', '  Listing project directory', '  ⎿  $ ls -la')).toBeUndefined();
    expect(of('● Words first.', '', '  Listing every folder of the', '  project', '  ⎿  $ ls -la')).toBeUndefined();
  });

  it('leaves the reply after it whole, and drops thinking folded into a group or alone', () => {
    expect(of('● Listing project directory', '  ⎿  a.md', '', '● Here is the answer.')).toBe('Here is the answer.');
    expect(of('● Words first.', '', '  Thought for 2s, read 1 file, ran 2 shell commands')).toBe('Words first.');
    expect(of('● Words first.', '', '  Thought for 1m 4s')).toBe('Words first.');
    expect(of('● Thought for a while, then chose the first.')).toBe('Thought for a while, then chose the first.');
  });

  it("never reads Claude's notice above the composer as the end of the reply", () => {
    const table = '┌──────┬───────┐\n│ repo │ state │\n├──────┼───────┤\n│ one  │ green │\n└──────┴───────┘';
    expect(pane('notice-above-composer-warning')).toContain('⚠ claude.ai connectors');
    expect(parseClaudeReply(pane('notice-above-composer-warning'), 64)).toBe(table);
    expect(pane('notice-above-composer-effort')).toContain('◐ medium · /effort');
    expect(parseClaudeReply(pane('notice-above-composer-effort'), 64)).toBe(table);
  });

  it('is not words before its `⎿` row is drawn either: a live group that begins with thinking (real frames)', () => {
    expect(pane('thinking-group-marker-on')).toContain('● Thinking for 12s, running 1 shell command…');
    expect(parseClaudeReply(pane('thinking-group-marker-on'), 120)).toBeUndefined();
    expect(pane('thinking-group-marker-off')).toContain('\n  Thinking for 12s, running 1 shell command…');
    expect(parseClaudeReply(pane('thinking-group-marker-off'), 120)).toBeUndefined();
    expect(of('● Thinking for 1s…')).toBeUndefined();
    expect(of('● Words first.', '', '  Thinking for 1m 2s, running 1 shell command…')).toBe('Words first.');
    expect(of('● Thinking for a second, I would keep it.')).toBe('Thinking for a second, I would keep it.');
  });

  it('reads a group that wraps in a narrow pane as one row', () => {
    const wrapped = [
      '  Searched for 2 patterns, read 1 file, listed 1 directory,',
      '  ran 3 shell commands · 2 failed',
    ];
    expect(of('● Words first.', '', ...wrapped)).toBe('Words first.');
    expect(of('● Words first.', '', ...wrapped, '', '  And the answer.')).toBe('Words first.\n\nAnd the answer.');
    expect(
      of('● Searching for 2 patterns, reading 1 file, listing 1', '  directory, running 3 shell commands…'),
    ).toBeUndefined();
  });

  it("never reads Claude's own news, drawn with a reply's marker, as the reply (real frames)", () => {
    expect(pane('notice-background-command')).toContain(
      '● Background command "Wait in the background" completed (exit code 0)',
    );
    expect(parseClaudeReply(pane('notice-background-command'), 120)).toBeUndefined();
    expect(pane('notice-agent-finished')).toContain('● Agent "Explore the repo" finished');
    expect(parseClaudeReply(pane('notice-agent-finished'), 120)).toBeUndefined();
    expect(pane('notice-agents-launched')).toContain('● 2 background agents launched');
    expect(parseClaudeReply(pane('notice-agents-launched'), 120)).toBeUndefined();
    expect(of('● Background command "Wait in the', '  background" failed with exit code 1')).toBeUndefined();
    expect(of('● Agent "Explore" finished, and it found two bugs.')).toBe(
      'Agent "Explore" finished, and it found two bugs.',
    );
  });
});
