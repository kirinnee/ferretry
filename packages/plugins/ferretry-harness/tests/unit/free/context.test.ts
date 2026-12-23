import { describe, expect, test } from 'bun:test';
import {
  contextBlock,
  environmentLines,
  mcpNote,
  type ContextFacts,
} from '../../../agent/modes/free/lib/context-block.ts';
import { statusLine } from '../../../agent/modes/free/lib/status-line.ts';
import { childEnvironment } from '../../../agent/modes/free/lib/shell-env.ts';
import type { ModelMessage, ToolHost, ToolSpec } from '../../../contract/index.ts';
import {
  asMessage,
  bashCallsOf,
  noteMessage,
  toolRefs,
  userMessage,
  withPrefix,
} from '../../../agent/modes/free/lib/messages.ts';
import { mcpPortOf } from '../../../agent/modes/free/lib/mcp-port.ts';

const facts: ContextFacts = {
  cwd: '/w/p',
  os: 'Linux 7.0 (x64)',
  shell: 'zsh',
  date: '2026-12-08',
  gitRoot: '/w/p',
  files: [],
  skills: [],
  mcpServers: [],
};

describe('the <context> block of the first user message (session.py:1052-1075)', () => {
  test('a bare session has the environment only', () => {
    expect(contextBlock(facts)).toBe(
      '<context>\n<environment>\ncwd: /w/p\nos: Linux 7.0 (x64)\nshell: zsh (commands run in bash -lc)\ndate: 2026-12-08\ngit repository: /w/p\n</environment>\n</context>\n\n',
    );
  });

  test('no git repository: no such line', () => {
    expect(environmentLines({ ...facts, gitRoot: null })).not.toContain('git repository');
  });

  test('user and project instructions are tagged with their paths and stripped', () => {
    const block = contextBlock({
      ...facts,
      files: [
        { kind: 'user_instructions', path: '/h/AGENTS.md', text: '\n  be brief \n\n' },
        { kind: 'project_instructions', path: '/w/p/CLAUDE.md', text: 'use bun' },
      ],
    });
    expect(block).toContain('<user_instructions path="/h/AGENTS.md">\nbe brief\n</user_instructions>');
    expect(block).toContain('<project_instructions path="/w/p/CLAUDE.md">\nuse bun\n</project_instructions>');
    expect(block.indexOf('user_instructions')).toBeLessThan(block.indexOf('project_instructions'));
  });

  test('each instruction file is cut at 40 000 characters and names the full file', () => {
    const text = `${'a'.repeat(40_000)}TAIL`;
    const block = contextBlock({ ...facts, files: [{ kind: 'user_instructions', path: '/h/AGENTS.md', text }] });
    expect(block).toContain(`${'a'.repeat(40_000)}\n…[truncated; full file: /h/AGENTS.md]\n</user_instructions>`);
    expect(block).not.toContain('TAIL');
    expect(
      contextBlock({ ...facts, files: [{ kind: 'user_instructions', path: '/p', text: 'a'.repeat(40_000) }] }),
    ).not.toContain('truncated');
  });

  test('skills are listed, and none means no block', () => {
    const block = contextBlock({
      ...facts,
      skills: [{ name: 'deploy', description: 'ship it', path: '/s/deploy/SKILL.md' }],
    });
    expect(block).toContain(
      '<skills>\nInstructions the person keeps for particular kinds of task, one file each. Read a file when your task matches its description.\n- deploy: ship it (/s/deploy/SKILL.md)\n</skills>',
    );
    expect(contextBlock(facts)).not.toContain('<skills>');
  });

  test('MCP servers get a note that names fy-mcp', () => {
    const block = contextBlock({ ...facts, mcpServers: ['files', 'docs'] });
    expect(block).toContain(mcpNote(['files', 'docs'], 'fy-mcp'));
    expect(block).toContain("`fy-mcp <server>` lists a server's tools");
    expect(block).toContain(
      "`fy-mcp <server> <tool> '<JSON arguments>'` calls it (use '{}' for none).\n- files\n- docs\n</mcp_servers>",
    );
  });
});

describe('the per-turn status line (agent.py status_line)', () => {
  const m = {
    turn: 7,
    contextTokens: 12_345,
    contextWindow: 200_000,
    inputTokens: 1_234_567,
    cachedTokens: 1_000_000,
    outputTokens: 8_000,
    costUsd: 1.234,
    elapsedMs: 150_000,
  };

  test('turn, context / window, totals, cost, minutes', () => {
    expect(statusLine(m)).toBe(
      '[harness] turn 7 | context 12,345 / 200,000 tokens | total in 1,234,567 (cached 1,000,000) out 8,000 | $1.23 | 2.5 min elapsed',
    );
  });

  test('no window and an unknown price leave those parts out', () => {
    expect(statusLine({ ...m, contextWindow: null, costUsd: null })).toBe(
      '[harness] turn 7 | context 12,345 tokens | total in 1,234,567 (cached 1,000,000) out 8,000 | 2.5 min elapsed',
    );
  });
});

describe('the environment a command sees', () => {
  const base = {
    PATH: '/usr/bin',
    HOME: '/h',
    ANTHROPIC_AUTH_TOKEN: 'sk-secret',
    ANTHROPIC_BASE_URL: 'https://x',
    FY_TOKEN: 'owner',
    GONE: undefined,
  };

  test('the provider credential, its base url and the daemon token never reach a command', () => {
    const env = childEnvironment(base, { remove: ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'] });
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/h' });
  });

  test('a name that looks like a credential never reaches a command, but the session’s own token stays', () => {
    const env = childEnvironment(
      {
        PATH: '/usr/bin',
        FY_SESSION_TOKEN: 'sess',
        MY_SERVICE_SECRET: 's',
        STRIPE_API_KEY: 'k',
        DB_PASSWORD: 'p',
        PLAIN: 'ok',
      },
      { remove: ['PLAIN2', 'FY_SESSION_TOKEN'] },
    );
    expect(env).toEqual({ PATH: '/usr/bin', FY_SESSION_TOKEN: 'sess', PLAIN: 'ok' });
    expect(childEnvironment({ PLAIN2: 'x', B: 'y' }, { remove: ['PLAIN2'] })).toEqual({ B: 'y' });
  });

  test('the shim directory goes first on PATH and the extras are added', () => {
    const env = childEnvironment(base, { remove: [], pathPrefix: '/s/bin', set: { X: '1' } });
    expect(env.PATH).toBe('/s/bin:/usr/bin');
    expect(env.X).toBe('1');
    expect(childEnvironment({}, { remove: [], pathPrefix: '/s/bin' }).PATH).toBe('/s/bin');
  });
});

describe('messages of the contract', () => {
  const call: ModelMessage = {
    role: 'assistant',
    parts: [
      { type: 'text', text: 't' },
      { type: 'tool-call', id: 'c', name: 'bash', input: { command: 'date', description: 'Show date' } },
      { type: 'native', wire: 'anthropic-messages', value: { type: 'thinking' } },
    ],
  };

  test('the person and the harness speak as user text', () => {
    expect(userMessage('hi')).toEqual({ role: 'user', content: 'hi' });
    expect(noteMessage('n')).toEqual({ role: 'user', content: 'n' });
  });

  test('tool references and bash calls are read back out of a message', () => {
    expect(toolRefs(call)).toEqual({ calls: ['c'], results: [] });
    expect(toolRefs({ role: 'tool', callId: 'c', text: 'o' })).toEqual({ calls: [], results: ['c'] });
    expect(toolRefs(userMessage('x'))).toEqual({ calls: [], results: [] });
    expect(bashCallsOf(call)).toEqual([{ command: 'date', description: 'Show date' }]);
    expect(bashCallsOf(userMessage('x'))).toEqual([]);
  });

  test('a call whose input is not an object, or another tool, is not a bash call', () => {
    const other = (name: string, input: unknown): ModelMessage => ({
      role: 'assistant',
      parts: [{ type: 'tool-call', id: 'x', name, input }],
    });
    expect(bashCallsOf(other('bash', 'not json'))).toEqual([]);
    expect(bashCallsOf(other('bash', [1]))).toEqual([]);
    expect(bashCallsOf(other('bash', null))).toEqual([]);
    expect(bashCallsOf(other('other', {}))).toEqual([]);
    expect(bashCallsOf(other('bash', {}))).toEqual([{ command: '', description: '' }]);
  });

  test('the schema accepts the contract shapes and refuses the rest', () => {
    expect(asMessage(call)).toEqual(call);
    expect(
      asMessage({ role: 'user', content: [{ type: 'image', mediaType: 'image/png', data: 'AA==' }] }),
    ).not.toBeNull();
    expect(asMessage({ role: 'tool', callId: 'c', text: 'o', isError: true })).not.toBeNull();
    expect(asMessage({ role: 'user', content: 5 })).toBeNull();
    expect(asMessage({ role: 'system', content: 'x' })).toBeNull();
    expect(asMessage({ role: 'tool', callId: '', text: '' })).toBeNull();
    expect(asMessage(null)).toBeNull();
  });

  test('a prefix goes before the first text of a user message, whatever its shape', () => {
    expect(withPrefix(userMessage('hi'), '<c>')).toEqual({ role: 'user', content: '<c>hi' });
    expect(
      withPrefix(
        {
          role: 'user',
          content: [
            { type: 'image', mediaType: 'image/png', data: 'AA==' },
            { type: 'text', text: 'see' },
          ],
        },
        '<c>',
      ),
    ).toEqual({
      role: 'user',
      content: [
        { type: 'image', mediaType: 'image/png', data: 'AA==' },
        { type: 'text', text: '<c>see' },
      ],
    });
    expect(
      withPrefix({ role: 'user', content: [{ type: 'image', mediaType: 'image/png', data: 'AA==' }] }, '<c>'),
    ).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: '<c>' },
        { type: 'image', mediaType: 'image/png', data: 'AA==' },
      ],
    });
    expect(withPrefix(call, '<c>')).toBe(call);
  });
});

describe('MCP servers as the host lists them', () => {
  const spec = (name: string): ToolSpec => ({
    name,
    description: `d ${name}`,
    input: { type: 'object' },
    kind: 'other',
  });
  const calls: [string, unknown][] = [];
  const host: ToolHost = {
    list: () => [spec('files__read'), spec('files__write'), spec('docs__find'), spec('plain')],
    call: async (name: string, input: unknown) => {
      calls.push([name, input]);
      return name === 'files__write' ? { ok: false as const, text: 'denied' } : { ok: true as const, text: 'fine' };
    },
  };

  test("the servers are the prefixes; a tool without one is the host's own", () => {
    expect(mcpPortOf(host).servers()).toEqual(['files', 'docs']);
    expect(
      mcpPortOf(host)
        .listTools('files')
        .map(t => t.name),
    ).toEqual(['read', 'write']);
    expect(mcpPortOf(host).listTools('plain')).toEqual([]);
  });

  test('a call goes to the exposed name and its failure is an error answer', async () => {
    const port = mcpPortOf(host);
    expect(await port.callTool('files', 'read', { a: 1 }, new AbortController().signal)).toEqual({
      isError: false,
      text: 'fine',
    });
    expect(await port.callTool('files', 'write', {}, new AbortController().signal)).toEqual({
      isError: true,
      text: 'denied',
    });
    expect(calls[0]).toEqual(['files__read', { a: 1 }]);
  });
});
