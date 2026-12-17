import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCodexReply } from '../../daemon/lib/pane-reply.ts';

/** Real captures of Codex 0.170.0 (110 columns) streaming a fake model's reply, saved as `capture-pane -p -S -400`. */
const pane = (name: string): string =>
  readFileSync(join(import.meta.dirname, '../fixtures/reply-draft', `${name}.txt`), 'utf8');
const COLUMNS = 110;

const FINAL = [
  '<voice>Here is the first spoken line.</voice>',
  '',
  'Here is the opening paragraph of the reply, which is long enough that the terminal has to wrap it onto more than one row of the screen, so we can prove that the wraps are joined again into one paragraph.',
  '',
  'Things to know:',
  '',
  '• first list item that is also fairly long so that it wraps around the edge of the pane when it is drawn',
  '• second item',
  '• third item',
  '',
  'const answer = 42;',
  'console.log(answer);',
  '',
  // The model put a newline here, but the row above is full: where the TUI would have wrapped anyway, a newline reads as a wrap.
  'Closing paragraph with a final thought that again is long enough to wrap at least once in the terminal pane. <voice>And this is the last spoken line.</voice>',
].join('\n');

describe('the reply Codex is painting', () => {
  it('reads nothing while only the Working row is drawn, and nothing once the turn is over (the reply has landed)', () => {
    expect(parseCodexReply(pane('working-no-text-yet'), COLUMNS)).toBeUndefined();
    expect(parseCodexReply(pane('finished'), COLUMNS)).toBeUndefined();
    expect(parseCodexReply(pane('finished-with-tip'), COLUMNS)).toBeUndefined();
  });

  it('reads the first line and the front of the reply as the stream paints it', () => {
    expect(parseCodexReply(pane('first-line'), COLUMNS)).toBe('<voice>Here is the');
    expect(parseCodexReply(pane('first-row-partial'), COLUMNS)).toBe(
      '<voice>Here is the first spoken line.</voice>\nHere is the opening paragraph of the reply, which is long enough that the',
    );
    const mid = parseCodexReply(pane('mid-stream'), COLUMNS) as string;
    expect(FINAL.startsWith(mid.slice(0, -'• first list item that is also f'.length))).toBe(true);
    expect(mid.endsWith('\n• first list item that is also f')).toBe(true);
    const late = parseCodexReply(pane('late-stream'), COLUMNS) as string;
    // The reflow that puts a blank row before the closing paragraph has not been drawn yet.
    expect(FINAL.startsWith(late.slice(0, late.indexOf('Closing')).trimEnd())).toBe(true);
    expect(late.endsWith('Closing paragraph with a final thought that again is long')).toBe(true);
  });

  it('reads the whole reply when the last row is not followed by the turn’s end', () => {
    const screen = pane('finished').replace(/^\s*Worked for.*\n/gmu, '');
    expect(parseCodexReply(screen, COLUMNS)).toBe(FINAL);
    const withTip = pane('finished-with-tip').replace(/^\s*Worked for.*\n/gmu, '');
    expect(parseCodexReply(withTip, COLUMNS)).toBe(FINAL);
  });

  it('reads nothing from a screen with no composer, no cell after the last prompt, or a bare marker', () => {
    expect(parseCodexReply('', COLUMNS)).toBeUndefined();
    expect(parseCodexReply('• words\nno composer', COLUMNS)).toBeUndefined();
    expect(parseCodexReply('› go\n\n› Ask Codex to do anything', COLUMNS)).toBeUndefined();
    expect(parseCodexReply('• old\n\n› go\n\n› Ask Codex', COLUMNS)).toBeUndefined();
    expect(parseCodexReply('› go\n\n•\n\n› Ask Codex', COLUMNS)).toBeUndefined();
  });

  it('reads nothing when the last cell is work or a status, and the words of a later cell when the work is behind it', () => {
    const composer = '› Ask Codex to do anything';
    expect(parseCodexReply(`› go\n\n• Ran ls -la\n  └ total 0\n\n${composer}`, COLUMNS)).toBeUndefined();
    expect(parseCodexReply(`› go\n\n• Running ls -la\n\n${composer}`, COLUMNS)).toBeUndefined();
    expect(parseCodexReply(`› go\n\n• Working (3s • esc to interrupt)\n\n${composer}`, COLUMNS)).toBeUndefined();
    expect(parseCodexReply(`› go\n\n• Ran ls -la\n  └ total 0\n\n• Now the answer.\n\n${composer}`, COLUMNS)).toBe(
      'Now the answer.',
    );
    // A message that merely starts like a work cell, but is a sentence, is words.
    expect(parseCodexReply(`› go\n\n• Running the tests passed.\n\n${composer}`, COLUMNS)).toBe(
      'Running the tests passed.',
    );
    // A flush row after the cell ends it, and a one-space-indented row is kept as a row.
    expect(
      parseCodexReply(`› go\n\n• Words here\n one more\n\n■ Conversation interrupted\n\n${composer}`, COLUMNS),
    ).toBe('Words here\none more');
    expect(parseCodexReply(`› go\r\n\r\n• Crlf words\r\n\r\n${composer}`, COLUMNS)).toBe('Crlf words');
  });

  it('reads a cell whose first row is blank as its words from the first non-blank row', () => {
    expect(parseCodexReply('› go\n\n•\n  words after a bare marker\n\n› Ask Codex', COLUMNS)).toBe(
      'words after a bare marker',
    );
  });

  it('reads nothing from an edit cell with its diff rows and the approval overlay under it (real 0.170.0 capture)', () => {
    const screen = pane('edit-approval');
    expect(screen).toContain('• Added hello.txt (+2 -0)');
    expect(screen).toContain('Would you like to make the following edits?');
    expect(parseCodexReply(screen, COLUMNS)).toBeUndefined();
    // Even with the choice row gone from the composer, the cell is work and the overlay is not part of it.
    const noChoice = screen.replace(/^› 1\. Yes.*$/mu, '› Ask Codex to do anything');
    expect(parseCodexReply(noChoice, COLUMNS)).toBeUndefined();
  });

  it('reads nothing from an edit cell that is the last cell, and only the reply that follows it', () => {
    // The real capture while the model is thinking again: the edit cell, then the Working row.
    expect(parseCodexReply(pane('edit-working'), COLUMNS)).toBeUndefined();
    // The edit cell with no Working row under it (the frame between the two).
    const bare = pane('edit-working').replace(/^• Working.*\n/mu, '');
    expect(bare).not.toContain('Working');
    expect(parseCodexReply(bare, COLUMNS)).toBeUndefined();
    // The finished turn: the reply after the edit, and the turn is over.
    expect(parseCodexReply(pane('edit-then-reply-finished'), COLUMNS)).toBeUndefined();
    const live = pane('edit-then-reply-finished').replace(/^\s*Worked for.*\n/gmu, '');
    expect(parseCodexReply(live, COLUMNS)).toStartWith('Here is the final answer after the tool work');
  });

  it('treats an edit heading, a diff row and a continuation row as work whatever else follows', () => {
    const composer = '› Ask Codex to do anything';
    const of = (...cell: string[]) => parseCodexReply(`› go\n\n${cell.join('\n')}\n\n${composer}`, COLUMNS);
    expect(of('• Edited src/a.ts (+2 -1)', '    1 +x', '    2 -y')).toBeUndefined();
    expect(of('• Edited src/a.ts (+2 -1)')).toBeUndefined();
    expect(of('• Updated the file', '    3 +x')).toBeUndefined();
    expect(of('• Ran cd x', '  │ ls', '  and more words')).toBeUndefined();
    // A message that opens like a work cell but holds no work row is words.
    expect(of('• Updated the file and the tests.', '  Second row.')).toBe(
      'Updated the file and the tests.\nSecond row.',
    );
    // The overlay's heading ends the cell, whatever its rows say.
    expect(of('• Some words', '', '  Would you like to run the following command?', '  $ ls')).toBe('Some words');
  });

  it('reads the ruled Worked-for row as the turn’s end, and a sentence that starts the same way as words', () => {
    const composer = '› Ask Codex to do anything';
    const ruled = `› go\n\n• All done here.\n\n─ Worked for 3s ──────────────────\n\n${composer}`;
    expect(parseCodexReply(ruled, COLUMNS)).toBeUndefined();
    expect(parseCodexReply(ruled.replace('3s', '1m 05s'), COLUMNS)).toBeUndefined();
    expect(
      parseCodexReply('› go\n\n• All done here.\n\n  Worked for 3s • 01:42\n\n' + composer, COLUMNS),
    ).toBeUndefined();
    expect(parseCodexReply('› go\n\n• I\n  Worked for 3 years on this.\n\n' + composer, COLUMNS)).toBe(
      'I\nWorked for 3 years on this.',
    );
  });
});
