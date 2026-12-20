import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { McpServer } from '../../../cli/lib/serve/server.ts';
import { clientToolsPort } from '../../../cli/lib/serve/port.ts';

const definition = { name: 'standup_read', description: 'Read standup', inputSchema: { type: 'object' } };
const request = (method: string, params?: unknown) => ({ jsonrpc: '2.0', id: 1, method, params });

describe('approved added-plugin MCP provider', () => {
  test('lists added tools beside built-ins, refuses collisions and checks the live list again on call', async () => {
    // Arrange
    let tools = [definition, { ...definition, name: 'terminal_list' }, definition];
    const calls: unknown[] = [];
    const subject = new McpServer(
      {
        call: async () => ({ text: 'built in' }),
        added: async () => tools,
        callAdded: async (name, args) => {
          calls.push({ name, args });
          return { text: 'added answer' };
        },
      },
      { name: 'test', version: '1.0.0' },
    );
    // Act / Assert
    const list = (await subject.handle(request('tools/list'))) as { result: { tools: { name: string }[] } };
    expect(list.result.tools.filter(tool => tool.name === 'standup_read')).toHaveLength(1);
    expect(list.result.tools.filter(tool => tool.name === 'terminal_list')).toHaveLength(1);
    expect(
      await subject.handle(request('tools/call', { name: 'standup_read', arguments: { today: true } })),
    ).toMatchObject({ result: { content: [{ type: 'text', text: 'added answer' }] } });
    expect(calls).toEqual([{ name: 'standup_read', args: { today: true } }]);
    tools = [];
    expect(await subject.handle(request('tools/call', { name: 'standup_read' }))).toMatchObject({
      error: { code: -32602 },
    });
    expect(calls).toHaveLength(1);
  });

  test('an unavailable provider preserves static tools; discovery is bounded and a call failure is an error result', async () => {
    const failed = new McpServer(
      {
        call: async () => ({ text: '' }),
        added: async () => {
          throw new Error('off');
        },
      },
      { name: 'test', version: '1.0.0' },
    );
    expect(await failed.handle(request('tools/list'))).toMatchObject({
      result: { tools: expect.arrayContaining([expect.objectContaining({ name: 'terminal_list' })]) },
    });
    const stalled = new McpServer(
      { call: async () => ({ text: '' }), added: () => new Promise(() => {}) },
      { name: 'test', version: '1.0.0', sleep: async () => {} },
    );
    expect(await stalled.handle(request('tools/list'))).toMatchObject({ result: { tools: expect.any(Array) } });
    const bad = new McpServer(
      {
        call: async () => ({ text: '' }),
        added: async () => [definition],
        callAdded: async () => {
          throw new Error('no running version');
        },
      },
      { name: 'test', version: '1.0.0' },
    );
    expect(await bad.handle(request('tools/call', { name: 'standup_read' }))).toMatchObject({
      result: { isError: true },
    });
  });

  test('provider discovery and execution use fixed guarded bridges, never a dynamic unguarded name', async () => {
    const calls: unknown[] = [];
    let answer: unknown = { text: '', data: { tools: [definition] } };
    const client = {
      tool: async (name: string, input: unknown) => {
        calls.push({ name, input });
        return answer;
      },
    } as unknown as PluginClient;
    const subject = clientToolsPort(client);
    expect(await subject.added!()).toEqual([definition]);
    answer = { text: 'done' };
    expect(await subject.callAdded!('standup_read', { count: 1 })).toEqual({ text: 'done' });
    expect(calls).toEqual([
      { name: 'plugin_tools_list', input: {} },
      { name: 'plugin_tool_call', input: { name: 'standup_read', input: { count: 1 } } },
    ]);
    answer = { text: 'disabled', isError: true };
    expect(await subject.added!()).toEqual([]);
    answer = { text: 'bad', data: { tools: 'wrong shape' } };
    await expect(subject.added!()).rejects.toThrow();
  });
});
