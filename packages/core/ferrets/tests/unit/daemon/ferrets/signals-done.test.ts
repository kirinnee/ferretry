import { describe, expect, test } from 'bun:test';
import type { FerretSummary } from '../../../../contract/index.ts';
import { ferretId } from '../../../../contract/testing/index.ts';
import { FerretSignals } from '../../../../daemon/lib/ferrets/signals.ts';

/** The signal route's subsystem tells `ferret.done` once a `done` retired the ferret, and says nothing for any other signal. */
const F1 = ferretId('f1');
const view = { id: F1 } as unknown as FerretSummary;

const world = (signal: () => Promise<unknown> = async () => ({})) => {
  const told: { ferret: string; message: string | undefined }[] = [];
  const signals = new FerretSignals(
    { signal } as never,
    { resolve: () => F1, view: async () => view },
    (ferret, message) => void told.push({ ferret, message }),
  );
  return { signals, told };
};

describe('FerretSignals tells a done', () => {
  test('a done is told with the ferret and its own words, after the signal was recorded', async () => {
    const { signals, told } = world();
    await signals.signal('f1', { kind: 'done', message: 'built and tested' });
    expect(told).toEqual([{ ferret: F1, message: 'built and tested' }]);
  });

  test('a done with no words is told with none', async () => {
    const { signals, told } = world();
    await signals.signal('f1', { kind: 'done' });
    expect(told).toEqual([{ ferret: F1, message: undefined }]);
  });

  test('a wait, a question or long work is not a done', async () => {
    const { signals, told } = world();
    await signals.signal('f1', { kind: 'working' });
    await signals.signal('f1', { kind: 'waiting', condition: 'ci' });
    expect(told).toEqual([]);
  });

  test('a signal that failed is not told: the ferret did not finish', async () => {
    const { signals, told } = world(async () => {
      throw new Error('the pane could not be stopped');
    });
    await expect(signals.signal('f1', { kind: 'done' })).rejects.toThrow('the pane could not be stopped');
    expect(told).toEqual([]);
  });

  test('with nobody listening a done still answers the ferret as it is', async () => {
    const signals = new FerretSignals({ signal: async () => ({}) } as never, {
      resolve: () => F1,
      view: async () => view,
    });
    expect(await signals.signal('f1', { kind: 'done' })).toBe(view);
  });
});
