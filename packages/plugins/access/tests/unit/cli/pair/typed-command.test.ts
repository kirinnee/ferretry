import { describe, expect, test } from 'bun:test';
import { typedCommand } from '../../../../cli/lib/pair/typed-command.ts';

const found = (path: string | undefined) => () => path;

describe('the command a person can type in this terminal', () => {
  test('is the short name when the terminal finds it', () => {
    expect(typedCommand('fy', found('/home/a/.local/bin/fy'), '/home/a/.local/bin/fy')).toBe('fy');
  });
  test('is the full path right after an install, when the terminal does not know the folder yet', () => {
    expect(typedCommand('fy', found(undefined), '/home/a/.local/bin/fy')).toBe('/home/a/.local/bin/fy');
  });
  test('quotes a path with a space or a quote in it', () => {
    expect(typedCommand('fy', found(undefined), "/Users/a b/it's/fy")).toBe("'/Users/a b/it'\\''s/fy'");
  });
  test('stays the short name when it runs from source', () => {
    expect(typedCommand('fy', found(undefined), '/usr/bin/bun')).toBe('fy');
  });
});
