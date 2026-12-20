import { describe, it } from 'bun:test';
import should from 'should';
import { ownPaneViewers, sideTerminalViewers, type TerminalHoldReads } from '../../daemon/lib/terminal-holds.ts';

const reads = (over: Partial<TerminalHoldReads<string>> = {}): TerminalHoldReads<string> => ({
  of: async () => [],
  holders: async () => ({ holders: [] }),
  paneWatchers: async () => ({ kind: 'read', watchers: 0 }),
  ...over,
});
const fails = async (): Promise<never> => Promise.reject(new Error('unreadable'));

describe('who has a side terminal open', () => {
  it('should add up the viewers of every terminal the count knows', async () => {
    const terminals = reads({
      of: async () => [{ viewers: 1 }, { viewers: 2 }],
      holders: async () => ({ holders: [{ sessionId: 'f1', count: 2 }] }),
    });
    should(await sideTerminalViewers(terminals, 'f1')).equal(3);
  });

  it('should say nobody for a ferret with no terminal, whatever others hold', async () => {
    const terminals = reads({ holders: async () => ({ holders: [{ sessionId: 'other', count: 4 }] }) });
    should(await sideTerminalViewers(terminals, 'f1')).equal(0);
  });

  it('should not believe a list shorter than the count', async () => {
    const terminals = reads({ holders: async () => ({ holders: [{ sessionId: 'f1', count: 1 }] }) });
    should(await sideTerminalViewers(terminals, 'f1')).be.undefined();
  });

  it('should be unproved when the list, the count or Terminals itself is missing', async () => {
    should(await sideTerminalViewers(reads({ of: fails }), 'f1')).be.undefined();
    should(await sideTerminalViewers(reads({ holders: fails }), 'f1')).be.undefined();
    should(await sideTerminalViewers(undefined, 'f1')).be.undefined();
  });
});

describe('who has the own pane open', () => {
  const unreadable = reads({ paneWatchers: async () => ({ kind: 'unreadable' }) });

  it('should count who is on it, without asking what it runs in', async () => {
    const terminals = reads({ paneWatchers: async () => ({ kind: 'read', watchers: 2 }) });
    should(await ownPaneViewers(terminals, 'f1', fails)).equal(2);
  });

  it('should be unproved when a pane could not be read, or what it runs in is not known', async () => {
    should(await ownPaneViewers(unreadable, 'f1', async () => '%12')).be.undefined();
    should(await ownPaneViewers(unreadable, 'f1', async () => undefined)).be.undefined();
    should(await ownPaneViewers(unreadable, 'f1', fails)).be.undefined();
    should(await ownPaneViewers(reads({ paneWatchers: fails }), 'f1', async () => 'acp-1')).be.undefined();
    should(await ownPaneViewers(undefined, 'f1', async () => 'acp-1')).be.undefined();
  });

  it('should say nobody for a ferret that runs in no pane', async () => {
    should(await ownPaneViewers(unreadable, 'f1', async () => 'acp-1')).equal(0);
  });
});
