import { describe, expect, it } from 'bun:test';
import type { LoginEnvironmentVariable } from '../../../contract/index.ts';
import { variableRows } from '../../../app/features/login-environment.tsx';

const key = (extra: object): LoginEnvironmentVariable => ({
  name: 'FIREWORKS_API_KEY',
  kind: 'secret',
  secrets: ['FIREWORKS_API_KEY'],
  set: true,
  ...extra,
});

describe('variableRows', () => {
  it('should show a variable two halves both carry once, naming both halves', () => {
    const rows = variableRows([key({ harness: 'codex' }), key({ tool: 'opencode' })]);

    expect(rows.map(row => [row.variable.name, row.halves])).toEqual([['FIREWORKS_API_KEY', ['Codex', 'opencode']]]);
  });

  it('should keep two variables of one name apart when their values differ, and an untagged one unlabelled', () => {
    const rows = variableRows([
      { name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: 'https://a.example' },
      { name: 'MODEL', kind: 'plain', value: 'one', harness: 'codex' },
      { name: 'MODEL', kind: 'plain', value: 'two', tool: 'opencode' },
    ]);

    expect(rows.map(row => [row.variable.name, row.halves])).toEqual([
      ['ANTHROPIC_BASE_URL', []],
      ['MODEL', ['Codex']],
      ['MODEL', ['opencode']],
    ]);
  });
});
