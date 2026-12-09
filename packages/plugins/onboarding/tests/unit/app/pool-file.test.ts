/** A login file's `pool`, read and set as TEXT: one top-level line changes, every comment and every other key stays as written. */
import { describe, expect, it } from 'bun:test';
import { poolOfFile, withPool } from '../../../app/features/sign-in/pool-file.ts';

const FILE = '# my main login\nharness: claude-code\nstore: host # shared\n';

describe('poolOfFile', () => {
  it('is undefined for a file that names no pool', () => {
    expect(poolOfFile(FILE)).toBeUndefined();
  });

  it('reads personal and work, quoted or not, with a trailing comment', () => {
    expect(poolOfFile(`${FILE}pool: personal\n`)).toBe('personal');
    expect(poolOfFile(`${FILE}pool: "work" # office\n`)).toBe('work');
    expect(poolOfFile(`${FILE}pool: 'work'\n`)).toBe('work');
  });

  it('is undefined for a word that is neither, and ignores a nested key of the same name', () => {
    expect(poolOfFile(`${FILE}pool: other\n`)).toBeUndefined();
    expect(poolOfFile(`${FILE}claude:\n  pool: work\n`)).toBeUndefined();
  });
});

describe('withPool', () => {
  it('adds one line and keeps every other byte', () => {
    expect(withPool(FILE, 'work')).toBe(`${FILE}pool: work\n`);
  });

  it('adds the newline a last line was missing', () => {
    expect(withPool('harness: codex', 'personal')).toBe('harness: codex\npool: personal\n');
  });

  it('replaces only the pool line, comments and neighbours untouched', () => {
    const before = `${FILE}pool: personal\nlabel: Mine\n`;
    expect(withPool(before, 'work')).toBe(`${FILE}pool: work\nlabel: Mine\n`);
  });

  it('never touches a nested pool key', () => {
    const before = 'harness: claude-code\nclaude:\n  pool: personal\n';
    expect(withPool(before, 'work')).toBe(`${before}pool: work\n`);
  });
});
