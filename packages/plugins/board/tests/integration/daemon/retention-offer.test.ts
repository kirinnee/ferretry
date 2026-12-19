import { describe, expect, test } from 'bun:test';
import { boot } from './harness.ts';

describe('the board daemon half offers its archive to the kernel', () => {
  test('offers the task kind to the kernel at start and withdraws it when the plugin stops', async () => {
    const { host } = await boot();

    expect(host.retention.kinds()).toEqual(['task']);
    expect(host.retention.owners()).toEqual({ task: 'board' });
    expect(await host.retention.due('task', 'archive', new Date().toISOString() as never, 10)).toEqual([]);

    await host.stop();
    expect(host.retention.kinds()).toEqual([]);
  });
});
