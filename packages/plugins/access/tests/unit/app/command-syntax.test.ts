import { describe, expect, it } from 'bun:test';

import { type CommandTokenKind, tokenizeCommand } from '../../../app/lib/command-syntax.ts';

/** The words of a command with the kind each was read as (whitespace and line breaks left out). */
const kinds = (command: string): [string, CommandTokenKind][] =>
  tokenizeCommand(command)
    .filter(token => token.text.trim() !== '')
    .map(token => [token.text, token.kind]);

describe('tokenizeCommand', () => {
  it('reads a binary, its subcommand words, a flag and a url', () => {
    expect(kinds('fy daemon start --port https://example.test')).toEqual([
      ['fy', 'binary'],
      ['daemon', 'subcommand'],
      ['start', 'subcommand'],
      ['--port', 'flag'],
      ['https://example.test', 'url'],
    ]);
  });

  it('reads a runner word and the command after it as a binary', () => {
    expect(kinds('sudo -E fy pair')).toEqual([
      ['sudo', 'binary'],
      ['-E', 'flag'],
      ['fy', 'binary'],
      ['pair', 'subcommand'],
    ]);
  });

  it('reads an operator as an operator and starts the next command', () => {
    expect(kinds('curl -fsSL https://x.test | bash')).toEqual([
      ['curl', 'binary'],
      ['-fsSL', 'flag'],
      ['https://x.test', 'url'],
      ['|', 'operator'],
      ['bash', 'binary'],
    ]);
  });

  it('reads a quoted word as a string and a comment as the rest of the line', () => {
    expect(kinds('echo "two words" # not run')).toEqual([
      ['echo', 'binary'],
      ['"two words"', 'string'],
      ['# not run', 'comment'],
    ]);
  });

  it('swallows a heredoc body as strings and closes it on its delimiter', () => {
    expect(kinds("cat <<'EOF'\nfy pair\nEOF\nls")).toEqual([
      ['cat', 'binary'],
      ["<<'EOF'", 'operator'],
      ['fy pair', 'string'],
      ['EOF', 'operator'],
      ['ls', 'binary'],
    ]);
  });

  it('opens nothing for a heredoc marker that names no delimiter', () => {
    expect(kinds('cat <<\nls')).toEqual([
      ['cat', 'binary'],
      ['<<', 'plain'],
      ['ls', 'binary'],
    ]);
  });

  it('reads a word that is not a verb as plain', () => {
    expect(kinds('fy --version')).toEqual([
      ['fy', 'binary'],
      ['--version', 'flag'],
    ]);
    expect(kinds('fy pair /tmp/x')[2]).toEqual(['/tmp/x', 'plain']);
  });

  it('keeps every character: joining the tokens gives the command back', () => {
    const command = "sudo env A=1 fy daemon start # go\ncat <<-EOF\n  body  \nEOF\n  echo 'a b'  && ls";
    expect(
      tokenizeCommand(command)
        .map(token => token.text)
        .join(''),
    ).toBe(command);
  });
});
