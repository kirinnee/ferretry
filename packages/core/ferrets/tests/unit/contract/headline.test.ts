import { describe, expect, test } from 'bun:test';
import { ferretHeadline, PackIdSchema, readFerretHeadline } from '../../../contract/index.ts';
import { sessionView } from '../cli/session/session-fixtures.ts';

describe('the ferret headline', () => {
  test('is read back whole from what is printed, with every optional part or none', () => {
    const full = sessionView({
      id: 'a1',
      name: 'wren two',
      login: 'work',
      pack: PackIdSchema.parse('pk1'),
      parent: 'p0',
    });
    expect(ferretHeadline(full)).toBe(
      'wren two (a1)  working  claude-code  runtime=claude-alpha  login=work  pack=pk1  parent=p0  helper',
    );
    expect(readFerretHeadline(ferretHeadline(full))).toEqual({
      name: 'wren two',
      id: 'a1',
      state: 'working',
      harness: 'claude-code',
      runtime: 'claude-alpha',
      login: 'work',
      pack: 'pk1',
      parent: 'p0',
      role: 'helper',
    });
    const bare = sessionView({ runtime: undefined });
    expect(readFerretHeadline(ferretHeadline(bare))).toEqual({
      name: 'wren',
      id: 'ses-1',
      state: 'working',
      harness: 'claude-code',
      role: 'lead',
    });
  });

  test('any other line is not a headline', () => {
    for (const line of ['  /work/repo', 'note: a1 is still starting — watch it', 'wren (a1)  working  claude-code'])
      expect(readFerretHeadline(line)).toBeUndefined();
  });
});
