import { describe, expect, test } from 'bun:test';
import {
  DecisionsResponseSchema,
  MAX_SPLIT_TASKS,
  TopicMoveRequestSchema,
  readDecisions,
  readTopicMove,
  readTopicTree,
  splitAgendaTitle,
} from '../../../contract/index.ts';

describe('the sentence a split is asked in', () => {
  test('reads Split <x> into <new title>?', () => {
    expect(splitAgendaTitle('Board work', 'Topics')).toBe('Split Board work into Topics?');
  });

  test('is one line whatever the names hold, and clips long names so it always fits an agenda title', () => {
    const title = splitAgendaTitle(`  a\n b   ${'x'.repeat(300)}`, 'y'.repeat(300));
    expect(title).not.toContain('\n');
    expect(title.length).toBeLessThan(240);
    expect(title.startsWith('Split a b xxx')).toBe(true);
    expect(title).toContain('… into yyy');
    expect(title.endsWith('…?')).toBe(true);
  });

  test('clips by code point: a name cut at an emoji stays a well-formed title Asks takes', () => {
    const title = splitAgendaTitle(`${'a'.repeat(78)}😀 and more words here`, 'New');
    expect(title.isWellFormed()).toBe(true);
    expect(title).toBe(`Split ${'a'.repeat(78)}😀… into New?`);
  });

  test('is the same words every time: the CLI that asks and the route that checks agree', () => {
    expect(splitAgendaTitle('A', 'B')).toBe(splitAgendaTitle('A', 'B'));
  });
});

describe('the move request', () => {
  test('names the topic it goes to and the tasks, each once', () => {
    expect(TopicMoveRequestSchema.safeParse({ to: 'A2', tasks: ['F1', 'F2'], agenda: 'A5' }).success).toBe(true);
    expect(TopicMoveRequestSchema.safeParse({ to: 'A2', tasks: [] }).success).toBe(false);
    expect(TopicMoveRequestSchema.safeParse({ to: 'A2', tasks: ['F1', 'F1'] }).success).toBe(false);
    expect(TopicMoveRequestSchema.safeParse({ to: 'topic', tasks: ['F1'] }).success).toBe(false);
    expect(
      TopicMoveRequestSchema.safeParse({
        to: 'A2',
        tasks: Array.from({ length: MAX_SPLIT_TASKS + 1 }, (_, i) => `F${i + 1}`),
      }).success,
    ).toBe(false);
    expect(TopicMoveRequestSchema.safeParse({ to: 'A2', tasks: ['F1'], extra: 1 }).success).toBe(false);
  });
});

describe('the readers', () => {
  test('parse what the daemon sends, and refuse what it does not', () => {
    expect(readTopicMove({ from: 'A1', to: 'A2', moved: ['F1'], already: [] }).moved).toEqual(['F1']);
    expect(() => readTopicMove({ from: 'A1' })).toThrow();
    expect(readDecisions({ decisions: [] })).toEqual({ decisions: [] });
    expect(DecisionsResponseSchema.safeParse({ decisions: [{ key: 'x' }] }).success).toBe(false);
    expect(() => readTopicTree({})).toThrow();
    const tree = readTopicTree({
      topic: { id: 'A1', title: 'T', state: 'open' },
      top: [],
      tasks: [],
      lanes: {},
      counts: { total: 0, open: 0, closed: 0 },
      todo: [],
      truncated: false,
    });
    expect(tree.topic.title).toBe('T');
  });
});
