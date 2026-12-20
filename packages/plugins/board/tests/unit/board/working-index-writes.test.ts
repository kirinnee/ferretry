import { describe, expect, test } from 'bun:test';
import { CardActionRequestSchema } from '../../../contract/index.ts';
import { namedByAction, readsOpenBoard, writesDependencyGraph } from '../../../daemon/lib/board/working-index.ts';

const act = (request: object) => CardActionRequestSchema.parse(request);
const on = { id: 'F2' };

// 3487 round 5: the writes that end by settling the clash queue are the ones that read the open board and run alone.
describe('the writes that touch a task’s waits or claims', () => {
  const touching = [
    act({ action: 'block', reason: 'x', kind: 'decision', on }),
    act({ action: 'unblock', kind: 'decision', on }),
    act({ action: 'depend', task: on }),
    act({ action: 'undepend', task: on, reason: 'go' }),
    act({ action: 'file', path: 'x.ts' }),
    act({ action: 'file', path: 'x.ts', release: true }),
    act({ action: 'link', pr: 'https://github.com/o/r/pull/42' }),
    act({ action: 'reparent', parent: on }),
  ];
  const apart = [
    act({ action: 'block', reason: 'x' }),
    act({ action: 'block', reason: 'x', kind: 'someone-else' }),
    act({ action: 'unblock' }),
    act({ action: 'unblock', kind: 'someone-else' }),
    act({ action: 'link', branch: 'work/x' }),
    act({ action: 'note', text: 'hi' }),
    act({ action: 'order', order: 1 }),
  ];

  test.each(touching)('$action: reads the open board and is written alone', request => {
    expect(writesDependencyGraph(request)).toBe(true);
    expect(readsOpenBoard(request)).toBe(true);
  });

  test.each(apart)('$action without a task named: neither', request => {
    expect(writesDependencyGraph(request)).toBe(false);
  });

  test('a block or unblock that names no task judges the card alone', () => {
    expect(readsOpenBoard(act({ action: 'block', reason: 'x', kind: 'someone-else' }))).toBe(false);
    expect(readsOpenBoard(act({ action: 'unblock', kind: 'someone-else' }))).toBe(false);
  });

  test('the task a block, an unblock or a dependency names is read with its chain', () => {
    expect(namedByAction(act({ action: 'block', reason: 'x', kind: 'decision', on }))).toEqual(['F2']);
    expect(namedByAction(act({ action: 'unblock', kind: 'decision', on }))).toEqual(['F2']);
    expect(namedByAction(act({ action: 'unblock', kind: 'someone-else' }))).toEqual([]);
    expect(namedByAction(act({ action: 'depend', task: on }))).toEqual(['F2']);
    expect(namedByAction(act({ action: 'reparent', parent: null }))).toEqual([]);
    expect(namedByAction(act({ action: 'reparent', parent: on }))).toEqual(['F2']);
    expect(namedByAction(act({ action: 'note', text: 'x' }))).toEqual([]);
  });
});
