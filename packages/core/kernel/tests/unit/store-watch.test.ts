import { describe, expect, test } from 'bun:test';
import type { StoreHealth, WorkerHandle, WorkersPort } from '../../contract/index.ts';
import { StoreWatch } from '../../host/doctor-report.ts';
import { DB_LIMITS } from '../../worker-db/index.ts';

const base = (): { port: WorkersPort; starts: string[] } => {
  const starts: string[] = [];
  return {
    starts,
    port: {
      start: url => {
        starts.push(url.href);
        return {} as WorkerHandle;
      },
    },
  };
};

describe('StoreWatch', () => {
  test('starts through the base port and says nothing of a healthy store', () => {
    const told: string[] = [];
    const watch = new StoreWatch(sentence => void told.push(sentence));
    const { port, starts } = base();
    const wrapped = watch.portFor('board', port);
    wrapped.start(new URL('file:///a.worker.ts'));
    expect(starts).toEqual(['file:///a.worker.ts']);
    const stop = wrapped.track?.('tasks', () => ({ state: 'up', restarts: 0 }));
    expect(watch.lines()).toEqual([]);
    stop?.();
  });

  test('a store that gave up is a failing row naming the store and the sentence', () => {
    const watch = new StoreWatch(() => undefined);
    const wrapped = watch.portFor('board', base().port);
    const health: StoreHealth = { state: 'down', restarts: 4, lastError: 'the database worker keeps dying: x' };
    wrapped.track?.('tasks', () => health);
    const [line, ...rest] = watch.lines();
    expect(rest).toEqual([]);
    expect(line).toMatchObject({ plugin: 'board', state: 'fail', name: 'board: tasks store' });
    expect(line?.detail).toBe('tasks: the database worker keeps dying: x');
  });

  test('a down store says it retries by itself and that a restart only tries now', () => {
    const watch = new StoreWatch(() => undefined);
    watch.portFor('board', base().port).track?.('tasks', () => ({ state: 'down', restarts: 0 }));
    const fix = watch.lines()[0]?.fix;
    expect(fix).toContain(`retries by itself every ${DB_LIMITS.downRetryMs / 60_000} minutes`);
    expect(fix).toContain('Restarting the daemon only tries now');
    expect(fix).not.toContain('restart the daemon to try again');
  });

  test('a down store with no sentence still says so', () => {
    const watch = new StoreWatch(() => undefined);
    watch.portFor('board', base().port).track?.('tasks', () => ({ state: 'down', restarts: 0 }));
    expect(watch.lines()[0]?.detail).toBe('tasks: the database worker is down');
  });

  test('a store being reopened is a warning, with the reason when there is one', () => {
    const watch = new StoreWatch(() => undefined);
    const wrapped = watch.portFor('kernel', base().port);
    wrapped.track?.('receipts', () => ({ state: 'restarting', restarts: 1, lastError: 'ended (code 1)' }));
    wrapped.track?.('other', () => ({ state: 'restarting', restarts: 0 }));
    const lines = watch.lines();
    expect(lines.map(line => line.state)).toEqual(['warn', 'warn']);
    expect(lines[0]?.detail).toContain('(ended (code 1))');
    expect(lines[1]?.detail).not.toContain('(');
  });

  test('a closed store leaves the list and a sentence reaches the log with its plugin and store', () => {
    const told: Array<[string, unknown]> = [];
    const watch = new StoreWatch((sentence, fields) => void told.push([sentence, fields]));
    const wrapped = watch.portFor('board', base().port);
    const stop = wrapped.track?.('tasks', () => ({ state: 'down', restarts: 0 }));
    stop?.();
    expect(watch.lines()).toEqual([]);
    wrapped.warn?.('tasks', 'it ended');
    expect(told).toEqual([['it ended', { plugin: 'board', store: 'tasks' }]]);
  });
});
