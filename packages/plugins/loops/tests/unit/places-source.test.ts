import { describe, expect, test } from 'bun:test';
import { PlaceBorderSchema, PlaceSegmentSchema, PlaceTagSchema, type PlaceThing } from '@ferretry/core-asks/contract';
import { placesSource } from '../../daemon/lib/places-source.ts';

const thing = (id: string, kind: PlaceThing['kind'] = 'task'): PlaceThing => ({ kind, id });
/** F1 is on a loop, the loop of F2 has passed, F3 never had one. */
const source = placesSource({
  get: async task => (task === 'F1' ? { state: 'active' } : task === 'F2' ? { state: 'passed' } : undefined),
  active: async () => [{ task: 'F1' }],
});

describe('what Loops adds to a task', () => {
  test('a task on a loop wears a tag, has a part of its own and tells the ferret that starts on it', async () => {
    const tags = await source.tags?.([thing('F1'), thing('F2'), thing('F3'), thing('F1', 'topic')]);
    expect([...(tags ?? [])]).toEqual([['task:F1', { text: 'On a loop', means: 'A loop works on this task now' }]]);
    expect(PlaceTagSchema.safeParse(tags?.get('task:F1')).success).toBe(true);
    expect(PlaceSegmentSchema.safeParse(await source.segment?.(thing('F1'))).success).toBe(true);
    const text = await source.border?.(thing('F1'), 'work');
    expect(PlaceBorderSchema.safeParse(text).success).toBe(true);
    // The loop's own builder starts on the task too: its brief wins.
    expect(text).toContain('If that loop started you, do what its own text says.');
    expect(text).toContain('fy round stop F1');
  });

  test('a task no loop has now gets nothing, nor does a topic with the same number, nor a reviewer', async () => {
    for (const each of [thing('F2'), thing('F3'), thing('F1', 'topic')]) {
      expect(await source.segment?.(each)).toBeUndefined();
      expect(await source.border?.(each, 'work')).toBeUndefined();
    }
    expect(await source.border?.(thing('F1'), 'review')).toBeUndefined();
  });

  test('it adds nothing to a plan and says nothing after a verb: a task is just a task', () => {
    expect(source.planLines).toBeUndefined();
    expect(source.says).toBeUndefined();
  });
});
