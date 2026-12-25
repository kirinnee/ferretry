import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stepOf } from '@ferretry/kernel/contract';
import { FerretDetailsFile, FerretDetailsSchema } from '../../contract/state/ferret-files.state.ts';
import { FerretStartQueueFile, QueuedStartSchema } from '../../contract/state/start-queue.state.ts';

/**
 * Format 1 → 2 of `details.json` and `start-queue.json`: a start that went past the model advice keeps its note, and a
 * format-1 file (the real bytes in `tests/fixtures/upgrade/`: details.v1.json, start-queue.v1.json) reads the same, with
 * the stamped `format` taken off and every other key kept.
 */
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dir, '../fixtures/upgrade', name), 'utf8'));

describe('the model-check formats: one forward step each', () => {
  test('details.v1.json opens as format 2 with every key it had', () => {
    const old = fixture('details.v1.json') as { format: number };
    expect(old.format).toBe(1);
    const step = stepOf(FerretDetailsFile);
    expect(FerretDetailsFile.format).toBe(2);
    expect(step?.from).toBe(1);
    const body = (step as { run: (old: unknown) => unknown }).run(old);
    expect(body).not.toHaveProperty('format');
    expect(FerretDetailsSchema.parse(body)).toEqual({
      options: { model: 'claude-sonnet-5-5', effort: 'high' },
      title: 'Fix the login page',
      titleSource: 'auto',
    });
  });

  test('start-queue.v1.json opens as format 2 with every key it had', () => {
    const old = fixture('start-queue.v1.json') as { format: number };
    expect(old.format).toBe(1);
    const step = stepOf(FerretStartQueueFile);
    expect(FerretStartQueueFile.format).toBe(2);
    const body = (step as { run: (old: unknown) => unknown }).run(old);
    expect(body).not.toHaveProperty('format');
    expect(QueuedStartSchema.parse(body)).toMatchObject({
      name: 'fern1',
      waitingFor: 'memory',
      request: { by: 'ferret' },
    });
  });

  test('a body that is not an object is refused by the step, not passed on', () => {
    for (const file of [FerretDetailsFile, FerretStartQueueFile]) {
      const run = (stepOf(file) as { run: (old: unknown) => unknown }).run;
      for (const bad of [null, [], 'text', 3]) expect(() => run(bad)).toThrow(TypeError);
    }
  });
});
