import { describe, expect, test } from 'bun:test';
import type { StoreHealth, WorkerHandle, WorkersPort } from '../../../contract/index.ts';
import { workersFor } from '../../../host/permissions.ts';

/** A store's own report (`track`, `warn`) reaches the host through the granted port exactly as the base port gave it. */
const noStart: WorkersPort['start'] = () => ({}) as WorkerHandle;
const health: () => StoreHealth = () => ({ state: 'up', restarts: 0 });

describe('workersFor passes a store report through', () => {
  test("track and warn of the base port are the granted port's own", () => {
    const told: string[] = [];
    const base: WorkersPort = {
      start: noStart,
      track: store => {
        told.push(`track ${store}`);
        return () => void told.push(`untrack ${store}`);
      },
      warn: (store, sentence) => void told.push(`warn ${store}: ${sentence}`),
    };
    const port = workersFor(base, () => undefined);
    port.track?.('board', health)?.();
    port.warn?.('board', 'a sentence');
    expect(told).toEqual(['track board', 'untrack board', 'warn board: a sentence']);
  });

  test('a base port that reports nothing leaves the granted port reporting nothing', () => {
    const port = workersFor({ start: noStart }, () => undefined);
    expect(port.track).toBeUndefined();
    expect(port.warn).toBeUndefined();
  });
});
