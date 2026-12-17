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

  it('keeps the words before a tool heading whose result is not drawn yet, and a macOS marker, and a CRLF capture', () => {
    const rule = '─'.repeat(40);
    const composer = `${rule}\n❯ \n${rule}\n  ⏸ esc to interrupt`;
    const screen = `❯ go\r\n\r\n⏺ Let me look around.\r\n\r\n  Bash(ls -la)\r\n  ⎿  Running…\r\n\r\n${composer}`;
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
});
