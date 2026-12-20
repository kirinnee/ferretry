import { describe, expect, test } from 'bun:test';
import type { McpAdoptCandidate, McpCheckResult } from '@ferretry/plugin-mcp/contract';
import { mcpChoices, testSentence } from '../../contract/index.ts';

const candidate = (over: Partial<McpAdoptCandidate>): McpAdoptCandidate => ({
  id: 'a'.repeat(64),
  name: 'web',
  from: 'repo',
  url: 'https://mcp.example.test/mcp',
  env: [],
  headers: [],
  everywhere: false,
  profiles: [],
  ...over,
});

describe('what can still be picked', () => {
  test('leaves out what is placed; one server written into several runtimes is one choice', () => {
    const list = {
      profiles: ['default'],
      problems: ['p'],
      candidates: [
        candidate({ from: 'ferret', file: '/home/a' }),
        candidate({ id: 'b'.repeat(64), from: 'ferret', file: '/home/b' }),
        candidate({ id: 'c'.repeat(64), name: 'gh', from: 'host', file: '~/.claude.json', env: [{ name: 'T' }] }),
        candidate({ id: 'd'.repeat(64), name: 'gh', from: 'host', file: '~/.codex/config.toml', env: [{ name: 'T' }] }),
        candidate({ name: 'done', everywhere: true }),
        candidate({ name: 'carried', profiles: ['default'] }),
        candidate({ name: 'mine', from: 'added' }),
      ],
    };

    const actual = mcpChoices(list);

    expect(actual.choices.map(choice => [choice.name, choice.from, choice.where])).toEqual([
      ['web', 'ferret', '/home/a'],
      ['gh', 'host', '~/.claude.json'],
      ['gh', 'host', '~/.codex/config.toml'],
    ]);
    expect(actual.added).toEqual(['mine']);
    expect(actual.profiles).toEqual(['default']);
    expect(actual.problems).toEqual(['p']);
  });

  test('says each variable and header: its plain value, or that it is kept secret', () => {
    const actual = mcpChoices({
      profiles: [],
      problems: [],
      candidates: [
        candidate({ repo: 'app', env: [{ name: 'MODE', value: 'debug' }, { name: 'T' }], headers: ['X-A'] }),
        candidate({ name: 'bare', url: undefined, blocked: 'No.' }),
      ],
    });

    expect(
      actual.choices.map(choice => [choice.where, choice.runs, choice.variables, choice.hasKey, choice.blocked]),
    ).toEqual([
      [
        'app',
        'https://mcp.example.test/mcp',
        ['MODE=debug', 'T (kept secret)', 'header X-A (kept secret)'],
        true,
        undefined,
      ],
      ['bare', '', [], false, 'No.'],
    ]);
  });
});

describe('a test’s one sentence', () => {
  const result = (over: Partial<McpCheckResult>): McpCheckResult =>
    ({ name: 'web', outcome: 'error', ...over }) as McpCheckResult;

  test.each([
    [{ outcome: 'connected' as const, toolCount: 1 }, 'web works: 1 tool.'],
    [{ outcome: 'connected' as const, message: 'Note.' }, 'web works: 0 tools. Note.'],
    [{ outcome: 'needs-sign-in' as const }, 'web needs a sign-in first.'],
    [{ message: 'Could not reach it.' }, 'web does not work: Could not reach it.'],
    [{ outcome: 'not-approved' as const }, 'web does not work: no reason was given.'],
  ])('%o', (over, words) => {
    expect(testSentence(result(over))).toBe(words);
  });
});
