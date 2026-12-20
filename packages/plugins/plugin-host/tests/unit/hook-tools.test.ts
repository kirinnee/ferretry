import { describe, expect, test } from 'bun:test';
import { readDaemonHooks } from '../../daemon/lib/daemon-hooks.ts';
import { addedHookTools } from '../../daemon/lib/hook-tools.ts';
import { LiveDaemonHooks } from '../../daemon/lib/live-hooks.ts';
import { quietLog, TestClock } from './support.ts';

describe('added-tool governed bridge', () => {
  test('lists only live approved hooks, passes JSON input to the child and refuses removal after discovery', async () => {
    // Arrange
    const live = new LiveDaemonHooks(new TestClock(), quietLog);
    const subject = addedHookTools(live);
    const call = {} as never;
    expect((await subject.plugin_tools_list(call, {})).data).toEqual({ tools: [] });
    const hooks = readDaemonHooks('standup', {
      actions: {
        agentTools: [
          {
            name: 'standup_read',
            summary: 'Read',
            inputSchema: { type: 'object', properties: { count: { type: 'number' } }, required: ['count'] },
          },
        ],
      },
    });
    let ran = 0;
    live.replace('standup', hooks, async () => {
      ran += 1;
      return { status: 200, headers: {}, body: JSON.stringify({ text: 'done' }) };
    });
    // Act / Assert
    expect((await subject.plugin_tools_list(call, {})).data).toMatchObject({
      tools: [{ name: 'standup_read', description: 'Read' }],
    });
    expect(await subject.plugin_tool_call(call, { name: 'standup_read', input: { count: 2 } })).toEqual({
      text: 'done',
    });
    expect(ran).toBe(1);
    live.remove('standup');
    expect(await subject.plugin_tool_call(call, { name: 'standup_read', input: { count: 2 } })).toMatchObject({
      isError: true,
    });
    expect(ran).toBe(1);
    await expect(subject.plugin_tools_list(call, { extra: true })).rejects.toThrow();
    await expect(subject.plugin_tool_call(call, { name: '' })).rejects.toThrow();
  });
});
