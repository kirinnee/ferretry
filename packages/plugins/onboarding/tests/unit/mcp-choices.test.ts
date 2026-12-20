import { describe, expect, test } from 'bun:test';
import type { McpAdoptCandidate, McpCheckResult } from '@ferretry/plugin-mcp/contract';
import {
  type HarnessScan,
  harnessName,
  ImportItemIdSchema,
  importItemId,
  importNamedItemId,
} from '@ferretry/plugin-runtimes/contract';
import { hostImportChange, type McpImportWords, mcpChoices, testSentence } from '../../contract/index.ts';

const words: McpImportWords<HarnessScan['harness']> = {
  toolName: harnessName,
  partId: importItemId,
  namedId: importNamedItemId,
  isPartId: id => ImportItemIdSchema.safeParse(id).success,
};

const candidate = (over: Partial<McpAdoptCandidate>): McpAdoptCandidate => ({
  id: 'a'.repeat(64),
  name: 'web',
  from: 'repo',
  url: 'https://mcp.example.test/mcp',
  env: [],
  everywhere: false,
  profiles: [],
  ...over,
});

const harness = (over: Partial<HarnessScan> = {}): HarnessScan =>
  ({ harness: 'codex', mcpServers: [], skills: [], ...over }) as HarnessScan;

describe('what can still be picked', () => {
  test('leaves out what is placed, offers one server once, and lists tools’ own servers not added yet', () => {
    const list = {
      profiles: ['default'],
      problems: ['p'],
      candidates: [
        candidate({ from: 'ferret', file: '/home/a' }),
        candidate({ id: 'b'.repeat(64), from: 'ferret', file: '/home/b' }),
        candidate({ name: 'done', everywhere: true }),
        candidate({ name: 'carried', profiles: ['default'] }),
        candidate({ name: 'mine', from: 'added' }),
        candidate({ name: 'codex-both', from: 'added' }),
      ],
    };
    const tools = [harness({ mcpServers: ['mine', 'both', 'new'] })];

    const actual = mcpChoices(list, tools, [], words);

    expect(actual.choices.map(choice => [choice.name, choice.from, choice.blocked])).toEqual([
      ['web', 'ferret', undefined],
      ['new', 'host', 'Set up Codex first: it has no runtime here yet.'],
    ]);
    expect(actual.added).toEqual(['mine', 'codex-both']);
    expect(actual.profiles).toEqual(['default']);
  });

  test('a choice with no file says the name it came from; with no setup scan only files are offered', () => {
    const actual = mcpChoices(
      {
        profiles: [],
        problems: [],
        candidates: [candidate({ repo: 'app' }), candidate({ name: 'bare', url: undefined })],
      },
      undefined,
      [],
      words,
    );

    expect(actual.choices.map(choice => [choice.where, choice.runs, choice.hasKey])).toEqual([
      ['app', 'https://mcp.example.test/mcp', false],
      ['bare', '', false],
    ]);
  });
});

describe('the import of one tool’s picked servers', () => {
  test('names everything else as left out, its Codex profiles included', () => {
    const actual = hostImportChange(
      harness({ mcpServers: ['a', 'b'], codexProfiles: [{ name: 'fast' }] }),
      ['a'],
      words,
    );

    expect(actual).toMatchObject({ kind: 'setup.import', include: ['codex'] });
    expect((actual as { skip: string[] }).skip).toContain('codex:profile:fast');
    expect((actual as { skip: string[] }).skip).toContain('codex:mcp:b');
    expect((actual as { skip: string[] }).skip).not.toContain('codex:mcp:a');
  });

  test('imports nothing when something cannot be named as left out', () => {
    expect(() => hostImportChange(harness({ skills: ['a:b'] }), [], words)).toThrow('cannot be left out');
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
