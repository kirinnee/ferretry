import { describe, expect, test } from 'bun:test';
import { BoardError } from '../../../daemon/lib/board/errors.ts';
import { refuseLaneEdit, stageDropped, withoutOwnTopic } from '../../../daemon/lib/work/task-rules.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { TOPIC, workTask } from '../../support/work.ts';

describe('stageDropped', () => {
  test('a task with no work block is returned as it came', () => {
    const legacy = boardTask();
    expect(stageDropped(legacy)).toBe(legacy);
  });

  test.each(['done', 'superseded', 'dropped'] as const)('a task already %s is refused with the sentence', stage => {
    const finished = workTask({ stage });
    expect(() => stageDropped(finished)).toThrow(BoardError);
    expect(() => stageDropped(finished)).toThrow(`is ${stage}: a finished task is not dropped`);
  });

  test('a built task with a live proof drops and loses the proof', () => {
    const proving = workTask({ stage: 'built', proof: { via: 'watch', since: NOW } });
    const dropped = stageDropped(proving);
    expect(dropped.work?.stage).toBe('dropped');
    expect(dropped.work !== undefined && 'proof' in dropped.work).toBe(false);
  });

  test('a task that may still drop keeps the rest of its block', () => {
    const ready = workTask({ stage: 'work', topic: TOPIC });
    expect(stageDropped(ready).work).toEqual({ kind: 'make', stage: 'dropped', topic: TOPIC });
  });
});

describe('refuseLaneEdit', () => {
  test('a Work task is refused with what was asked of it', () => {
    expect(() => refuseLaneEdit(workTask(), 'moved')).toThrow(BoardError);
    expect(() => refuseLaneEdit(workTask(), 'moved')).toThrow(
      'is a Work task: its lane follows its stage, so it cannot be moved by lane',
    );
  });

  test('a legacy task passes', () => {
    expect(refuseLaneEdit(boardTask(), 'moved')).toBeUndefined();
  });
});

describe('withoutOwnTopic', () => {
  test('a task with a topic loses it and keeps the rest of its block', () => {
    const topped = workTask({ stage: 'work', topic: TOPIC });
    expect(withoutOwnTopic(topped).work).toEqual({ kind: 'make', stage: 'work' });
  });

  test('a task with no topic, or no block, is returned as it came', () => {
    const bare = workTask();
    const legacy = boardTask();
    expect([withoutOwnTopic(bare), withoutOwnTopic(legacy)]).toEqual([bare, legacy]);
    expect(withoutOwnTopic(legacy)).toBe(legacy);
  });
});
