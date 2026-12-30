/**
 * `ferrets.needs-you`, PROVIDED by Agenda: the ferrets of one machine that have asks waiting on the owner, from ONE Find page
 * of items and one of Requests (`in: 'me'`), live while watched, and the same answer as the nav badge's count (a resting ask and a notice wait on nobody).
 */
import { describe, expect, it } from 'bun:test';
import { isFerretsNeedsYou } from '@ferretry/core-ferrets/contract';
import { ChatLineMode } from '../../../app/lib/chat-line-mode.ts';
import { createNeedsYou, needsYouOf } from '../../../app/lib/needs-you-hook.ts';
import { askWorld, machineRow, page, row, sortedPages } from '../../support/app/ask-world.ts';

const immediate = {
  now: () => Date.now(),
  schedule: (run: () => void) => {
    setTimeout(run, 0);
    return () => undefined;
  },
};
const settle = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

/** A daemon whose `in: 'me'` list is whatever `rows()` says, and a feed whose asks-changed event the test fires. */
const scripted = (rows: () => ReturnType<typeof row>[]) => {
  const world = askWorld();
  const listeners = new Set<(payload: unknown) => void>();
  const base = world.client();
  return {
    world,
    client: {
      ...base,
      conditional: async () => ({ status: 200, etag: `"${Math.random()}"`, body: page(rows()) }),
      subscribe: ((_event: unknown, listener: (payload: unknown) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }) as never,
    } as never,
    announce: () => {
      for (const listener of listeners) listener({});
    },
    listeners,
  };
};

describe('the ferrets.needs-you provider', () => {
  it('builds a value Ferrets accepts, and reads nothing until something watches', () => {
    const daemon = scripted(() => []);
    const hook = createNeedsYou(daemon.client, immediate);
    expect(isFerretsNeedsYou(hook)).toBe(true);
    expect(hook.needing().size).toBe(0);
    expect(daemon.listeners.size).toBe(0);
  });

  it('says which ferrets wait on the owner, with the count, the first ask and when the newest began', async () => {
    const daemon = scripted(() => [
      row(1, { from: 'asking', title: 'Which branch?', at: '2026-08-01T10:00:00.000Z' }),
      row(2, { from: 'asking', at: '2026-08-01T12:00:00.000Z' }),
      row(3, { from: 'noted', type: 'notice' }),
    ]);
    const hook = createNeedsYou(daemon.client, immediate, new ChatLineMode());
    const release = hook.watch();
    await settle();
    expect([...hook.needing().keys()]).toEqual(['asking']);
    expect(hook.needing().get('asking')).toEqual({
      count: 2,
      latestAt: '2026-08-01T12:00:00.000Z',
      ask: 'Which branch?',
      first: expect.any(Function),
      waitingOnOwner: 2,
      lineShown: true,
    });
    release();
  });

  it('says a ferret that stands at a Request, card or no card; the number for its chat’s side stays the items’', async () => {
    const world = askWorld();
    world.daemon.pagesFor = sortedPages(() => [
      machineRow(1, 'conversation', 'conversation.prompt:p:permission:asking:x', {
        type: 'permission',
        title: 'Run the watering script',
        from: 'asking',
      }),
      machineRow(2, 'vault', 'vault.input:x', { type: 'input', title: 'Type the garden password', from: 'typing' }),
      row(3, { from: 'typing', title: 'Pick a colour' }),
    ]);
    const hook = createNeedsYou(world.client() as never, immediate, new ChatLineMode());
    const release = hook.watch();
    await settle();
    expect(hook.needing().get('asking')).toMatchObject({ count: 1, ask: 'Run the watering script', waitingOnOwner: 0 });
    expect(hook.needing().get('typing')).toMatchObject({ count: 2, waitingOnOwner: 1 });
    // Only a Request (a permission) waits for this ferret: there is no item to open, so no function: the number stays text.
    expect(hook.needing().get('asking')?.first, 'only Requests: no function').toBeUndefined();
    expect(hook.needing().get('typing')?.first, 'an item waits: a function').toBeDefined();
    release();
  });

  it('says nothing of a ferret that only keeps a topic: no number on its row in the list, none on the chat’s side', async () => {
    const daemon = scripted(() => [row(1, { from: 'gardener', type: 'topic' })]);
    const hook = createNeedsYou(daemon.client, immediate, new ChatLineMode());
    const release = hook.watch();
    await settle();
    expect(hook.needing().size).toBe(0);
    release();
  });

  it('tells its listeners when the answer changes, and reads again when an ask changes', async () => {
    let held = [row(1, { from: 'one' })];
    const daemon = scripted(() => held);
    const hook = createNeedsYou(daemon.client, immediate);
    let heard = 0;
    hook.subscribe(() => (heard += 1))();
    hook.subscribe(() => (heard += 1));
    const release = hook.watch();
    await settle();
    expect([...hook.needing().keys()]).toEqual(['one']);
    const first = hook.needing();
    held = [row(9, { from: 'two' })];
    daemon.announce();
    await settle();
    expect([...hook.needing().keys()]).toEqual(['two']);
    expect(hook.needing()).not.toBe(first);
    expect(heard).toBeGreaterThanOrEqual(2);
    release();
  });

  it('stops listening for asks when the last watcher lets go, however often one is released', () => {
    const daemon = scripted(() => []);
    const hook = createNeedsYou(daemon.client, immediate);
    const a = hook.watch();
    const b = hook.watch();
    expect(daemon.listeners.size).toBe(1);
    a();
    a();
    expect(daemon.listeners.size).toBe(1);
    b();
    expect(daemon.listeners.size).toBe(0);
  });

  it('watches with no event feed at all', async () => {
    const { subscribe: _gone, ...bare } = scripted(() => [row(1, { from: 'f' })]).client as { subscribe: unknown };
    const hook = createNeedsYou(bare as never, immediate);
    const release = hook.watch();
    await settle();
    expect(hook.needing().size).toBe(1);
    release();
  });

  it('draws no count from a page this device only holds', async () => {
    const world = askWorld({ '': page([row(1, { from: 'f' })]) });
    const hold = world.client();
    const { readAskPage, ME_QUERY } = await import('../../../app/lib/ask-find.ts');
    world.daemon.pages[''] = page([row(1, { from: 'f' })]);
    await readAskPage(hold, ME_QUERY);
    world.daemon.hang = true;
    const hook = createNeedsYou(world.client() as never, immediate);
    const release = hook.watch();
    await settle();
    expect(hook.needing().size).toBe(0);
    release();
  });

  it('says per ferret whether its chat draws the agenda line, and tells listeners when that changes', async () => {
    const lines = new ChatLineMode();
    const daemon = scripted(() => [row(1, { from: 'f' })]);
    const hook = createNeedsYou(daemon.client, immediate, lines);
    let heard = 0;
    hook.subscribe(() => (heard += 1));
    const release = hook.watch();
    await settle();
    const daemonName = 'this-daemon';
    expect(hook.needing().get('f')?.lineShown).toBe(true);
    lines.report(daemonName, 'f', false);
    expect(hook.needing().get('f')?.lineShown).toBe(false);
    expect(heard).toBeGreaterThan(0);
    release();
    lines.report(daemonName, 'f', true);
  });

  it('is one value per client', () => {
    const daemon = scripted(() => []);
    expect(needsYouOf(daemon.client)).toBe(needsYouOf(daemon.client));
    expect(needsYouOf(daemon.client)).not.toBe(needsYouOf(scripted(() => []).client));
  });

  describe('first: where a plain press on a ferret’s number goes', () => {
    const open = (daemon: ReturnType<typeof scripted>, rows: () => ReturnType<typeof row>[]) => {
      const hook = createNeedsYou(daemon.client, immediate, new ChatLineMode());
      return { hook, rows };
    };
    it('names the FIRST item that waits on the owner, in the order the next item follows by itself, as a screen the shell can spell', async () => {
      const rows = [
        row(1, { from: 'f', title: 'Newer', at: '2026-08-01T12:00:00.000Z' }),
        row(2, { from: 'f', title: 'Older', at: '2026-08-01T10:00:00.000Z' }),
        row(3, { from: 'other', title: 'Another ferret', at: '2026-08-01T09:00:00.000Z' }),
      ];
      const daemon = scripted(() => rows);
      const { hook } = open(daemon, () => rows);
      const release = hook.watch();
      await settle();
      const target = hook.needing().get('f')?.first?.();
      expect(target?.plugin).toBe('agenda');
      expect(target?.screen).toBe('agenda-ask');
      const { ferret, ask } = target?.params ?? {};
      expect(ferret).toBe('f');
      // The one that waited longest, number 1 of this ferret's row, whatever the machine lists first; never an item of another ferret.
      expect(ask).toBe('A2');
      release();
    });

    it('names the one the machine did not take before all others, as the item’s own count does', async () => {
      const rows = [row(1, { from: 'f' }), row(2, { from: 'f' })];
      const daemon = scripted(() => rows);
      const hook = createNeedsYou(daemon.client, immediate, new ChatLineMode(), undefined, undefined, () => [
        { itemId: 'A2' },
      ]);
      const release = hook.watch();
      await settle();
      expect(hook.needing().get('f')?.first?.()?.params.ask).toBe('A2');
      release();
    });

    it('is asked at the press: an item answered or put off meanwhile is not named, and nothing left names nothing (the chat opens)', async () => {
      let rows = [
        row(1, { from: 'f', title: 'One', at: '2026-08-01T10:00:00.000Z' }),
        row(2, { from: 'f', title: 'Two', at: '2026-08-01T11:00:00.000Z' }),
      ];
      const daemon = scripted(() => rows);
      const { hook } = open(daemon, () => rows);
      const release = hook.watch();
      await settle();
      const first = hook.needing().get('f')?.first;
      expect(first?.()?.params.ask).toBe('A1');
      // The first is put off elsewhere and the machine has said so; the number on the screen is still the old one.
      rows = [
        row(1, { from: 'f', title: 'One', waiting: 'snoozed', at: '2026-08-01T10:00:00.000Z' }),
        rows[1] as never,
      ];
      daemon.announce();
      await settle();
      expect(first?.()?.params.ask, 'put off elsewhere: the next one that waits').toBe('A2');
      rows = [];
      daemon.announce();
      await settle();
      expect(first?.(), 'none left').toBeUndefined();
      release();
    });

    it('is the same function for the same ferret while its entry stands, so a list does not draw again for it', async () => {
      const daemon = scripted(() => [row(1, { from: 'f' })]);
      const hook = createNeedsYou(daemon.client, immediate, new ChatLineMode());
      const release = hook.watch();
      await settle();
      const kept = hook.needing().get('f')?.first;
      expect(kept).toBeDefined();
      daemon.announce();
      await settle();
      expect(hook.needing().get('f')?.first).toBe(kept);
      release();
    });
  });
});
