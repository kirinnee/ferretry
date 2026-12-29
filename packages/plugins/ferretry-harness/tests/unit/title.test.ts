import { describe, expect, test } from 'bun:test';
import { titleOf } from '../../agent/core/permission.ts';

describe('the title of a tool call', () => {
  test('is the tool and its first telling line, never longer than a request may be asked with', () => {
    expect(titleOf('bash', { command: 'ls\nrm x' })).toBe('bash: ls');
    expect(titleOf('bash', { command: 'a'.repeat(114) })).toBe(`bash: ${'a'.repeat(114)}`);
    // The name counts too: 115 letters behind `bash: ` made 121, and such a request could only be denied.
    const cut = titleOf('bash', { description: 'a'.repeat(115) });
    expect(cut).toHaveLength(120);
    expect(cut.endsWith('...')).toBe(true);
    expect(titleOf('think', {})).toBe('think');
  });
});
