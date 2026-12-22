import { describe, expect, it } from 'bun:test';
import { shellCommandOf } from '../../../daemon/reader/lib/time-facts.ts';

/**
 * The commands of a Codex script are read with one linear pass over at most its first 20,000 characters. What is read is
 * tests/unit/reader/time-facts.test.ts, at a small size; this file holds only the time, on scripts of a megabyte.
 */
describe('reading the commands of a Codex script of a megabyte', () => {
  it('answers inside a second whether the command is far off, a huge literal, or one of many calls', () => {
    const filler = `/* ${'x'.repeat(1_000_000)} */\n`;
    const many = 'await tools.exec_command({ cmd: `bun test ${f}` });\n'.repeat(20_000);
    const before = performance.now();
    expect(shellCommandOf('exec', `${filler}await tools.exec_command({ cmd: \`bun test\` });`)).toBeUndefined();
    expect(shellCommandOf('exec', `await tools.exec_command({ cmd: \`${'a'.repeat(1_000_000)}\` });`)).toBeUndefined();
    expect(shellCommandOf('exec', many)).toContain('bun test ');
    expect(performance.now() - before).toBeLessThan(1_000);
  });
});
