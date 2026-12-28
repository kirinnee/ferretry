import { describe, expect, test } from 'bun:test';
import { typedCommand } from '../../../../cli/lib/pair/typed-command.ts';

const MINE = '/home/a/.local/bin/fy';
const CELLAR = '/opt/homebrew/Cellar/ferretry/5.0.0/bin/fy';
const LINK = '/opt/homebrew/bin/fy';

describe('the command a person can type in this terminal', () => {
  test('is the short name when the person typed it, also through a link of Homebrew or Nix', () => {
    expect(typedCommand('fy', { typed: 'fy', program: MINE, found: MINE })).toBe('fy');
    expect(typedCommand('fy', { typed: 'fy', program: CELLAR, found: LINK })).toBe('fy');
  });
  test('is the short name when a path started it and the short name finds that same file', () => {
    expect(typedCommand('fy', { typed: MINE, program: MINE, found: MINE })).toBe('fy');
    expect(typedCommand('fy', { typed: LINK, program: CELLAR, found: LINK })).toBe('fy');
  });
  test('is the full path right after an install, when the terminal does not know the folder yet', () => {
    expect(typedCommand('fy', { typed: MINE, program: MINE, found: undefined })).toBe(MINE);
  });
  test('is the full path when the short name would start another program, such as version 4', () => {
    expect(typedCommand('fy', { typed: MINE, program: MINE, found: LINK })).toBe(MINE);
  });
  test('quotes a path with a space or a quote in it', () => {
    const program = "/Users/a b/it's/fy";
    expect(typedCommand('fy', { typed: program, program, found: undefined })).toBe("'/Users/a b/it'\\''s/fy'");
  });
  test('stays the short name when it runs from source', () => {
    expect(typedCommand('fy', { typed: 'bun', program: '/usr/bin/bun', found: undefined })).toBe('fy');
  });
});
