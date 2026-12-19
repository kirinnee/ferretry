/** A PAGE FROZEN: it is frozen, held for the window, then thawed, even when the wait is cut short. */
import { describe, expect, test } from 'bun:test';
import { freezePage } from '../../../realworld/bad-network/ferret-tail/freeze.ts';

describe('freezePage', () => {
  test('freezes, waits the window, then makes the page active again', async () => {
    // Arrange
    const log: string[] = [];
    const cdp = {
      send: async (method: string, params?: Record<string, unknown>) =>
        void log.push(`${method} ${JSON.stringify(params ?? {})}`),
    };
    // Act
    await freezePage(cdp, 30_000, async ms => void log.push(`sleep ${ms}`));
    // Assert
    expect(log).toEqual([
      'Page.enable {}',
      'Page.setWebLifecycleState {"state":"frozen"}',
      'sleep 30000',
      'Page.setWebLifecycleState {"state":"active"}',
    ]);
  });

  test('thaws the page even if the wait throws', async () => {
    // Arrange
    const states: string[] = [];
    const cdp = {
      send: async (_: string, params?: Record<string, unknown>) =>
        void (params?.state !== undefined && states.push(String(params.state))),
    };
    // Act
    const run = freezePage(cdp, 1, async () => Promise.reject(new Error('stopped')));
    // Assert
    await expect(run).rejects.toThrow('stopped');
    expect(states).toEqual(['frozen', 'active']);
  });
});
