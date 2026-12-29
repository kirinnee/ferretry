import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { Archivable, RetentionOutcome } from '../../../contract/index.ts';
import { RetentionRegistry } from '../../../host/retention.ts';
import { switchDeletingOff } from '../../../host/retention/wire.ts';
import { FakeRetention } from '../../../testing/index.ts';

const at = (iso: string): Instant => iso as Instant;
const done: RetentionOutcome = { done: true };

const archivable = (kind: string, log: string[] = []): Archivable => ({
  kind,
  due: async (action, _cutoff, limit) => {
    log.push(`due:${action}:${limit}`);
    return [{ id: `${kind}-1`, due: at('2026-12-01T00:00:00Z') }];
  },
  archive: async id => {
    log.push(`archive:${id}`);
    return done;
  },
  remove: async id => {
    log.push(`remove:${id}`);
    return { done: false, why: 'not_archived', sentence: `${id} is not archived yet` };
  },
});

describe('the retention registry records offers and runs nothing', () => {
  test('offer + kinds', () => {
    const registry = new RetentionRegistry();
    const log: string[] = [];
    registry.portFor('ferrets', () => {}).offer(archivable('ferret', log));
    registry.portFor('board', () => {}).offer(archivable('task', log));
    expect(registry.portFor('anyone', () => {}).kinds()).toEqual(['ferret', 'task']);
    expect(registry.offers().map(offer => [offer.plugin, offer.archivable.kind])).toEqual([
      ['ferrets', 'ferret'],
      ['board', 'task'],
    ]);
    expect(log).toEqual([]); // nothing ran
  });

  test('a second offer of the same kind throws a sentence naming both plugins', () => {
    const registry = new RetentionRegistry();
    registry.portFor('ferrets', () => {}).offer(archivable('ferret'));
    expect(() => registry.portFor('imposter', () => {}).offer(archivable('ferret'))).toThrow(
      /imposter.*ferret.*ferrets|ferrets.*ferret.*imposter/u,
    );
    expect(registry.offers()).toHaveLength(1);
  });

  test('dispose removes the offer, so the kind can be offered again', () => {
    const registry = new RetentionRegistry();
    const dispose = registry.portFor('ferrets', () => {}).offer(archivable('ferret'));
    dispose();
    dispose(); // idempotent
    expect(registry.portFor('x', () => {}).kinds()).toEqual([]);
    registry.portFor('other', () => {}).offer(archivable('ferret'));
    expect(registry.offers().map(offer => offer.plugin)).toEqual(['other']);
  });

  test('a plugin that stops drops its offers; a late dispose of a replaced offer drops nothing', () => {
    const registry = new RetentionRegistry();
    const stops: (() => void)[] = [];
    const dispose = registry.portFor('ferrets', fn => stops.push(fn)).offer(archivable('ferret'));
    for (const stop of stops) stop();
    expect(registry.offers()).toEqual([]);
    registry.portFor('other', () => {}).offer(archivable('ferret'));
    dispose(); // the stale handle must not remove the new owner's offer
    expect(registry.offers().map(offer => offer.plugin)).toEqual(['other']);
  });
});

describe('a plugin switches the deleting of its own kind off, and nothing else', () => {
  test('its own kind; another plugin’s, or one nobody offers, is refused', async () => {
    const registry = new RetentionRegistry();
    const off: string[] = [];
    const port = (plugin: string) =>
      registry.portFor(
        plugin,
        () => {},
        undefined,
        async kind => void off.push(kind),
      );
    port('ferrets').offer(archivable('ferret'));
    await port('ferrets').neverDelete('ferret');
    await expect(port('board').neverDelete('ferret')).rejects.toThrow('board does not offer retention kind ferret');
    await expect(port('ferrets').neverDelete('task')).rejects.toThrow('ferrets does not offer retention kind task');
    expect(off).toEqual(['ferret']);
  });

  test('one key is written and every other one stays; what is not written is said', async () => {
    const calls: unknown[] = [];
    const writer = (kind: 'written' | 'conflict') => ({
      write: async (target: { readonly plugin: string }, edit: unknown) => {
        calls.push([target.plugin, edit]);
        return kind === 'written' ? { kind, etag: 'e', loosened: [] } : { kind };
      },
    });
    await switchDeletingOff(writer('written'))('ferret');
    expect(calls).toEqual([
      ['kernel', { patch: { kinds: { ferret: { deleteAfter: 'off' } } }, within: ['kinds'], deep: true }],
    ]);
    await expect(switchDeletingOff(writer('conflict'))('ferret')).rejects.toThrow('nothing was switched off');
    await expect(switchDeletingOff(undefined)('ferret')).rejects.toThrow('nothing was switched off');
  });
});

describe('FakeRetention drives an offered Archivable by kind', () => {
  test('due / archive / remove reach the plugin and record the outcome', async () => {
    const fake = new FakeRetention();
    const log: string[] = [];
    fake.portFor('ferrets').offer(archivable('ferret', log));
    expect(fake.kinds()).toEqual(['ferret']);
    expect(await fake.due('ferret', 'archive', at('2026-12-09T00:00:00Z'), 5)).toEqual([
      { id: 'ferret-1', due: at('2026-12-01T00:00:00Z') },
    ]);
    expect(await fake.archive('ferret', 'f1')).toEqual(done);
    const refused = await fake.remove('ferret', 'f1');
    expect(refused).toEqual({ done: false, why: 'not_archived', sentence: 'f1 is not archived yet' });
    expect(log).toEqual(['due:archive:5', 'archive:f1', 'remove:f1']);
    expect(fake.outcomes).toEqual([
      { kind: 'ferret', action: 'archive', id: 'f1', outcome: done },
      { kind: 'ferret', action: 'delete', id: 'f1', outcome: refused },
    ]);
  });

  test('a kind nobody offered is an error that names it', async () => {
    const fake = new FakeRetention();
    await expect(fake.archive('ghost', 'x')).rejects.toThrow(/ghost/u);
  });

  test('the fake refuses a duplicate kind like the host does', () => {
    const fake = new FakeRetention();
    fake.portFor('a').offer(archivable('ferret'));
    expect(() => fake.portFor('b').offer(archivable('ferret'))).toThrow(/a.*b|b.*a/u);
  });
});

describe('FakeRetention.dueHolds: the due time is a cutoff, not now', () => {
  const items = [
    { id: 'a', due: at('2026-12-01T00:00:00.000Z') },
    { id: 'b', due: at('2026-12-02T00:00:00.000Z') },
    { id: 'c', due: at('2026-12-03T00:00:00.000Z') },
  ];
  const honest = (): Archivable => ({
    ...archivable('ferret'),
    due: async (_action, cutoff, limit) =>
      items.filter(item => (item.due as string) <= (cutoff as string)).slice(0, limit),
  });

  test('a plugin that honours the cutoff passes', async () => {
    const fake = new FakeRetention();
    fake.portFor('ferrets').offer(honest());
    await fake.dueHolds('ferret', 'archive', at('2026-12-02T00:00:00.000Z'));
  });

  test('a cutoff before an item returns nothing of it', async () => {
    const fake = new FakeRetention();
    fake.portFor('ferrets').offer(honest());
    expect(await fake.due('ferret', 'archive', at('2026-11-30T00:00:00.000Z'), 10)).toEqual([]);
  });

  test('a plugin that treats the cutoff as now (returns everything) is caught', async () => {
    const fake = new FakeRetention();
    fake.portFor('ferrets').offer({ ...archivable('ferret'), due: async () => items });
    await expect(fake.dueHolds('ferret', 'archive', at('2026-12-02T00:00:00.000Z'))).rejects.toThrow(/cutoff/u);
  });

  test('out of order, or missing the item at the cutoff, is caught', async () => {
    const unordered = new FakeRetention();
    unordered.portFor('ferrets').offer({
      ...archivable('ferret'),
      due: async (_a, cutoff) => items.filter(item => (item.due as string) <= (cutoff as string)).reverse(),
    });
    await expect(unordered.dueHolds('ferret', 'archive', at('2026-12-03T00:00:00.000Z'))).rejects.toThrow(/order/u);
    const silent = new FakeRetention();
    silent.portFor('ferrets').offer({ ...archivable('ferret'), due: async () => [] });
    await expect(silent.dueHolds('ferret', 'archive', at('2026-12-02T00:00:00.000Z'))).rejects.toThrow(
      /did not return/u,
    );
  });
});

describe('FakeRetention.removeHolds is the conformance check for `remove` (CORE-20)', () => {
  /** A plugin's items, and a `remove` that behaves (or does not, per `mode`). */
  const plugin = (mode: 'good' | 'deletes-live' | 'ignores-in-use') => {
    const items = new Map<string, { archived: boolean; busy: boolean }>([
      ['live', { archived: false, busy: false }],
      ['busy', { archived: true, busy: true }],
      ['idle', { archived: true, busy: false }],
    ]);
    const kind: Archivable = {
      kind: 'thing',
      due: async () => [],
      archive: async () => ({ done: true }),
      remove: async (id): Promise<RetentionOutcome> => {
        const item = items.get(id);
        if (item === undefined) return { done: false, why: 'gone', sentence: 'gone' };
        if (!item.archived && mode !== 'deletes-live')
          return { done: false, why: 'not_archived', sentence: 'not archived' };
        if (item.busy && mode !== 'ignores-in-use') return { done: false, why: 'in_use', sentence: 'busy' };
        items.delete(id);
        return { done: true };
      },
    };
    const fake = new FakeRetention();
    fake.portFor('test').offer(kind);
    const probes = {
      notArchived: 'live',
      inUse: 'busy',
      archived: 'idle',
      stillThere: async (id: string) => items.has(id),
    };
    return { fake, probes };
  };

  test('a remove that refuses what it must and removes what it may passes', async () => {
    const { fake, probes } = plugin('good');
    await fake.removeHolds('thing', probes);
  });

  test('a remove that deletes something that is not archived is caught with a sentence', async () => {
    const { fake, probes } = plugin('deletes-live');
    await expect(fake.removeHolds('thing', probes)).rejects.toThrow(/not archived must be refused not_archived/u);
  });

  test('a remove that ignores a send in flight is caught', async () => {
    const { fake, probes } = plugin('ignores-in-use');
    await expect(fake.removeHolds('thing', probes)).rejects.toThrow(/in_use/u);
  });
});
