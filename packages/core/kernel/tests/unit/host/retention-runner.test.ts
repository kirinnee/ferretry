import { describe, expect, test } from 'bun:test';
import { epochMs, instantFromEpochMs, milliseconds } from '@ferretry/std';
import type { Archivable, Log, Pacer, RetentionOutcome, RetentionYaml } from '../../../contract/index.ts';
import { RetentionYamlSchema } from '../../../contract/index.ts';
import type { RetentionOffer } from '../../../host/retention.ts';
import { PURGE_MAX_ITEMS, RetentionBusyError, RetentionRunner, purgeAgeMs } from '../../../host/retention/runner.ts';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-10T00:00:00Z');
const silent: Log = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Log;
const open: Pacer = { ask: () => ({ run: true }), done() {} };

interface Item {
  readonly id: string;
  readonly time: number;
  archived: boolean;
  /** An id the plugin refuses to remove. */
  inUse?: boolean;
}

/** A plugin's index as the runner meets it: due by cutoff, archive and remove acting on one id, every call counted. */
function plugin(kind: string, items: Item[]) {
  const calls = { due: [] as string[], archive: [] as string[], remove: [] as string[] };
  const archivable: Archivable = {
    kind,
    due: async (action, cutoff, limit) => {
      calls.due.push(`${action}:${limit}`);
      return items
        .filter(item => item.time <= epochMs(cutoff) && item.archived === (action === 'delete'))
        .sort((a, b) => a.time - b.time)
        .slice(0, limit)
        .map(item => ({ id: item.id, due: instantFromEpochMs(item.time) }));
    },
    archive: async id => {
      calls.archive.push(id);
      const item = items.find(entry => entry.id === id);
      if (item === undefined) return { done: false, why: 'gone', sentence: 'gone' };
      item.archived = true;
      return { done: true };
    },
    remove: async (id): Promise<RetentionOutcome> => {
      calls.remove.push(id);
      const index = items.findIndex(entry => entry.id === id);
      const item = items[index];
      if (item === undefined) return { done: false, why: 'gone', sentence: 'gone' };
      if (!item.archived) return { done: false, why: 'not_archived', sentence: `${id} is not archived` };
      if (item.inUse === true) return { done: false, why: 'in_use', sentence: `${id} has a send in flight` };
      items.splice(index, 1);
      return { done: true };
    },
  };
  return { archivable, calls };
}

const rules = (kinds: Record<string, { archiveAfter?: string; deleteAfter?: string }>): RetentionYaml =>
  RetentionYamlSchema.parse({ format: 1, kinds });

function runner(
  offers: readonly Archivable[],
  yaml: RetentionYaml | undefined | (() => RetentionYaml),
  options: { pacer?: Pacer; now?: () => number; log?: Log } = {},
) {
  return new RetentionRunner({
    offers: () => offers.map((archivable): RetentionOffer => ({ plugin: 'test', archivable })),
    rules: () => (typeof yaml === 'function' ? yaml() : yaml),
    nowMs: options.now ?? (() => NOW),
    pacer: options.pacer ?? open,
    yieldToLoop: async () => {},
    log: options.log ?? silent,
  });
}

const old = (id: string, hoursAgo: number, archived = false): Item => ({ id, time: NOW - hoursAgo * HOUR, archived });

describe('the runner archives by the cutoff, never by now', () => {
  test('an item younger than archiveAfter is not archived; an older one is', async () => {
    const items = [old('young', 1), old('older', 100)];
    const { archivable, calls } = plugin('ferret', items);
    await runner([archivable], rules({ ferret: { archiveAfter: '72h' } })).tick();
    expect(calls.archive).toEqual(['older']);
  });

  test('a rule that is off is never asked', async () => {
    const { archivable, calls } = plugin('ask', [old('a', 9999)]);
    await runner([archivable], rules({ ask: { archiveAfter: 'off' } })).tick();
    expect(calls.due).toEqual([]);
  });

  test('delete never runs by default, only by deleteAfter', async () => {
    const items = [old('gone-soon', 5000, true)];
    const { archivable, calls } = plugin('task', items);
    await runner([archivable], rules({ task: { archiveAfter: '72h' } })).tick();
    expect(calls.remove).toEqual([]);
    await runner([archivable], rules({ task: { archiveAfter: '72h', deleteAfter: '30d' } })).tick();
    expect(calls.remove).toEqual(['gone-soon']);
    expect(items).toEqual([]);
  });

  test.each(['off', '20d', '60d'])(
    'deleteAfter changed to %s while a pass deletes: not one more goes',
    async changed => {
      let deleteAfter = '30d';
      const { archivable, calls } = plugin('ferret', [
        old('a', 5000, true),
        old('b', 4000, true),
        old('c', 3000, true),
      ]);
      const kind: Archivable = {
        ...archivable,
        remove: async id => {
          deleteAfter = changed;
          return await archivable.remove(id);
        },
      };
      await runner([kind], () => rules({ ferret: { archiveAfter: '72h', deleteAfter } })).tick();
      expect(calls.remove).toEqual(['a']);
    },
  );

  test('switched off while the brake is asked: nothing goes; a purge by hand goes on whatever the setting', async () => {
    let deleteAfter = '30d';
    const { archivable, calls } = plugin('ferret', [old('a', 5000, true), old('b', 4000, true)]);
    const kind: Archivable = {
      ...archivable,
      mayDeleteBySetting: async () => {
        deleteAfter = 'off';
        return true;
      },
    };
    const run = runner([kind], () => rules({ ferret: { archiveAfter: '72h', deleteAfter } }));
    await run.tick();
    expect(calls.remove).toEqual([]);
    await run.purge('ferret', 0);
    expect(calls.remove).toEqual(['a', 'b']);
  });

  test('the plugin hears whether the setting asks or a person', async () => {
    const heard: unknown[] = [];
    const { archivable } = plugin('ferret', [old('a', 5000, true), old('b', 4000, true)]);
    const kind: Archivable = {
      ...archivable,
      remove: async (id, bySetting) => {
        heard.push([id, bySetting]);
        return bySetting === true ? { done: false, why: 'in_use', sentence: 'kept' } : await archivable.remove(id);
      },
    };
    await runner([kind], rules({ ferret: { archiveAfter: '72h', deleteAfter: '30d' } })).tick();
    expect(heard).toEqual([
      ['a', true],
      ['b', true],
    ]);
    await runner([kind], rules({ ferret: { archiveAfter: '72h' } })).purge('ferret', 0);
    expect(heard.slice(2)).toEqual([
      ['a', undefined],
      ['b', undefined],
    ]);
  });

  describe('a kind with a brake', () => {
    const asked: unknown[] = [];
    const braked = (items: Item[], answer: () => Promise<boolean>) => {
      asked.length = 0;
      const { archivable, calls } = plugin('ferret', items);
      const kind: Archivable = {
        ...archivable,
        mayDeleteBySetting: async after => {
          asked.push(after === undefined ? 'off' : (after as number) / HOUR);
          return await answer();
        },
      };
      return { kind, calls };
    };
    const month = rules({ ferret: { archiveAfter: '72h', deleteAfter: '30d' } });

    test('deletes by the setting only while the brake says yes, and is asked with the age on every pass', async () => {
      let may = false;
      const { kind, calls } = braked([old('due-for-long', 5000, true)], async () => may);
      const run = runner([kind], month);
      await run.tick();
      await run.tick();
      expect(calls.remove).toEqual([]);
      may = true;
      await run.tick();
      expect(calls.remove).toEqual(['due-for-long']);
      expect(asked).toEqual([720, 720, 720]);
    });

    test('is told that the setting is off, and a yes then deletes nothing', async () => {
      const { kind, calls } = braked([old('due-for-long', 5000, true)], async () => true);
      await runner([kind], rules({ ferret: { archiveAfter: '72h' } })).tick();
      expect(asked).toEqual(['off']);
      expect(calls.remove).toEqual([]);
    });

    test('a brake that cannot answer deletes nothing, says why once until it answered again, and archiving goes on', async () => {
      let fails = true;
      const { kind, calls } = braked([old('ended', 100), old('due-for-long', 5000, true)], async () => {
        if (fails) throw new Error('the agenda does not answer');
        return false;
      });
      const said: string[] = [];
      const log = { ...silent, warn: (message: string) => said.push(message) } as unknown as Log;
      const run = runner([kind], month, { log });
      await run.tick();
      await run.tick();
      expect(said).toEqual(['nothing is deleted by the setting: what has to be asked first could not answer']);
      fails = false;
      await run.tick();
      fails = true;
      await run.tick();
      expect(said).toHaveLength(2);
      expect(calls.archive).toEqual(['ended']);
      expect(calls.remove).toEqual([]);
    });

    test('a purge by hand never asks it', async () => {
      const { kind, calls } = braked([old('due-for-long', 5000, true)], async () => false);
      await runner([kind], month).purge('ferret', 0);
      expect(asked).toEqual([]);
      expect(calls.remove).toEqual(['due-for-long']);
    });
  });
});

describe('the runner stays under the pacer and never starves', () => {
  test('a pacer that says wait ends the tick before any act', async () => {
    const { archivable, calls } = plugin('ferret', [old('a', 100)]);
    const wait: Pacer = { ask: () => ({ run: false, wait: milliseconds(5000) }), done() {} };
    await runner([archivable], rules({ ferret: { archiveAfter: '72h' } }), { pacer: wait }).tick();
    expect(calls.due).toEqual([]);
    expect(calls.archive).toEqual([]);
  });

  test('150 stuck items at the head do not hide the one behind them, and are not asked again within the hour', async () => {
    let clock = NOW;
    const items: Item[] = Array.from({ length: 150 }, (_, index) => ({
      ...old(`stuck-${index}`, 5000 - index, true),
      inUse: true,
    }));
    items.push(old('free', 4000, true));
    const { archivable, calls } = plugin('task', items);
    const run = runner([archivable], rules({ task: { archiveAfter: '72h', deleteAfter: '30d' } }), {
      now: () => clock,
    });
    await run.tick();
    expect(items.some(item => item.id === 'free')).toBe(false);
    expect(calls.remove.filter(id => id.startsWith('stuck'))).toHaveLength(150);
    await run.tick();
    expect(calls.remove.filter(id => id.startsWith('stuck'))).toHaveLength(150); // deferred, not asked again
    clock += 61 * 60_000;
    await run.tick();
    expect(calls.remove.filter(id => id.startsWith('stuck'))).toHaveLength(300); // an hour later they are asked once more
  });

  test('a purge reaches the free item behind 150 in-use ones, and in-use ones are asked once', async () => {
    const items: Item[] = Array.from({ length: 150 }, (_, index) => ({
      ...old(`stuck-${index}`, 5000 - index, true),
      inUse: true,
    }));
    items.push(old('free', 4000, true));
    const { archivable, calls } = plugin('ferret', items);
    const [report] = await runner([archivable], undefined).purge('ferret', 0);
    expect(report?.deleted).toBe(1);
    expect(report?.skipped).toHaveLength(150);
    expect(calls.remove.filter(id => id.startsWith('stuck')).length).toBe(150);
    expect(items.map(item => item.id)).not.toContain('free');
  });

  test('a throwing plugin is a refusal with its message, and the pass goes on', async () => {
    const items = [old('boom', 5000, true), old('fine', 4000, true)];
    const { archivable } = plugin('ferret', items);
    const wrapped: Archivable = {
      ...archivable,
      remove: async id => {
        if (id === 'boom') throw new Error('disk on fire');
        return await archivable.remove(id);
      },
    };
    const [report] = await runner([wrapped], undefined).purge('ferret', 0);
    expect(report?.deleted).toBe(1);
    expect(report?.skipped).toEqual([{ id: 'boom', why: 'refused', sentence: 'disk on fire' }]);
  });
});

describe('fy purge: the dry run lists, --yes deletes archived only', () => {
  test('the dry run lists archived items and changes nothing', async () => {
    const items = [old('live', 5000), old('arch-1', 4000, true), old('arch-2', 3000, true)];
    const { archivable, calls } = plugin('ferret', items);
    const [due] = await runner([archivable], undefined).dueForPurge('ferret', 0);
    expect(due?.items.map(item => item.id)).toEqual(['arch-1', 'arch-2']);
    expect(due?.more).toBe(false);
    expect(calls.remove).toEqual([]);
    expect(items).toHaveLength(3);
  });

  test('--yes deletes the archived ones; the live one is untouched', async () => {
    const items = [old('live', 5000), old('arch-1', 4000, true), old('arch-2', 3000, true)];
    const { archivable } = plugin('ferret', items);
    const [report] = await runner([archivable], undefined).purge('ferret', 0);
    expect(report).toMatchObject({ kind: 'ferret', deleted: 2, gone: 0, more: false });
    expect(items.map(item => item.id)).toEqual(['live']);
  });

  test('olderThan keeps the newer archived items', async () => {
    const items = [old('arch-new', 24, true), old('arch-old', 24 * 40, true)];
    const { archivable } = plugin('ferret', items);
    const [report] = await runner([archivable], undefined).purge('ferret', purgeAgeMs('30d') as number);
    expect(report?.deleted).toBe(1);
    expect(items.map(item => item.id)).toEqual(['arch-new']);
  });

  test('a purge stops at the size bound and says more remain', async () => {
    const items = Array.from({ length: PURGE_MAX_ITEMS + 50 }, (_, index) => old(`a-${index}`, 5000 + index, true));
    const { archivable } = plugin('ferret', items);
    const [report] = await runner([archivable], undefined).purge('ferret', 0);
    expect(report?.deleted).toBe(PURGE_MAX_ITEMS);
    expect(report?.more).toBe(true);
    expect(items).toHaveLength(50);
  });

  test('a second purge beside a running one is refused', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => (release = resolve));
    const { archivable } = plugin('ferret', [old('a', 5000, true)]);
    const slow: Archivable = {
      ...archivable,
      remove: async id => {
        await gate;
        return await archivable.remove(id);
      },
    };
    const run = runner([slow], undefined);
    const first = run.purge('ferret', 0);
    await Promise.resolve();
    await expect(run.purge('ferret', 0)).rejects.toBeInstanceOf(RetentionBusyError);
    release();
    await first;
  });
});

describe('cost is the due items, never the history (M6)', () => {
  test('10,000 archived and nothing due: one due call per kind and action, no act', async () => {
    const items = Array.from({ length: 10_000 }, (_, index) => old(`h-${index}`, 1 + (index % 20), true));
    const { archivable, calls } = plugin('task', items);
    await runner([archivable], rules({ task: { archiveAfter: '72h', deleteAfter: '30d' } })).tick();
    expect(calls.due).toEqual(['archive:100', 'delete:100']);
    expect(calls.archive).toEqual([]);
    expect(calls.remove).toEqual([]);
  });
});
