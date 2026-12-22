import { describe, expect, it } from 'bun:test';
import { BUFFER_LIMITS } from '../../../daemon/worker/adapters/favicon-seen.ts';
import { openIconWatch } from '../../../daemon/worker/adapters/favicon-watch.ts';

/** A DevTools session that records what is sent on it. */
const session = (name: string, log: string[]) => ({
  on: () => undefined,
  send: async (method: string, params?: unknown) => {
    log.push(`${name} ${method} ${JSON.stringify(params ?? {})}`);
    return method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'MAIN', loaderId: 'L1' } } } : {};
  },
});

describe('the icon watcher’s DevTools session', () => {
  it('is a new session of its own, and the bounded Network.enable is sent on that one only', async () => {
    const log: string[] = [];
    const page = { name: 'page' };
    const asked: unknown[] = [];
    const context = {
      newCDPSession: async (given: unknown) => {
        asked.push(given);
        return session('watcher', log);
      },
    };
    const seen = await openIconWatch(context, page);
    expect(asked).toEqual([page]);
    expect(seen.loaderId()).toBe('L1');
    expect(log).toContain(`watcher Network.enable ${JSON.stringify(BUFFER_LIMITS)}`);
    // Anything else on the page (network emulation's bare Network.enable) goes through the worker's own page session, never this.
    expect(log.filter(line => line.includes('Network.enable'))).toHaveLength(1);
  });

  it('opens a fresh session for every page, never one it was handed before', async () => {
    const made: string[] = [];
    const context = {
      newCDPSession: async (_page: unknown) => {
        made.push(`s${made.length}`);
        return session(`s${made.length}`, []);
      },
    };
    await openIconWatch(context, {});
    await openIconWatch(context, {});
    expect(made).toEqual(['s0', 's1']);
  });

  it('fails when no session can be opened, which the caller treats as "not watched"', async () => {
    await expect(
      openIconWatch(
        {
          newCDPSession: async () => {
            throw new Error('page closed');
          },
        },
        {},
      ),
    ).rejects.toThrow('page closed');
  });
});
