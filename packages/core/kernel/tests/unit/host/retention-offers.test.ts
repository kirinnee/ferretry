import { describe, expect, test } from 'bun:test';
import type { Archivable, RetentionOutcome } from '../../../contract/index.ts';
import { RetentionRegistry } from '../../../host/retention.ts';
import { FakeRetention } from '../../../testing/index.ts';

const at = (iso: string): never => iso as never;
const done: RetentionOutcome = { done: true };

const archivable = (kind: string, log: string[] = []): Archivable => ({
  kind,
  due: async (action, _now, limit) => {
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
