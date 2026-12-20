import { describe, expect, test } from 'bun:test';
import { transcriptGuard } from '../../../tail/adapters/guard.ts';

describe('the fence over transcript files', () => {
  test('allows nothing until the pinned-root reader is its one path: no transcript is read unfenced', () => {
    const guard = transcriptGuard({ STATE: '/s' });
    expect(guard('/home/x/.claude/projects/p/s.jsonl')).toBe(false);
  });
});
