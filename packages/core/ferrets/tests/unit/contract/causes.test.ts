import { describe, expect, test } from 'bun:test';
import { type CauseRecord, CauseRecordSchema, stickyStopSentence } from '../../../contract/causes.ts';
import { T0 } from '../../../contract/testing/index.ts';

const line = (act: CauseRecord['act'], actor: CauseRecord['actor'], at = T0): CauseRecord => ({
  at,
  act,
  actor,
  reason: 'because',
  bootId: 'boot-1',
});

describe('the owner stop sentence', () => {
  test('should say who stopped it, since when, and who may start it again', () => {
    // Arrange / Act / Assert
    expect(stickyStopSentence(line('stop', { kind: 'owner' }))).toBe(
      `you stopped this ferret at ${T0}, so nothing else starts it again: only you can start it again`,
    );
  });
});

describe('a cause line', () => {
  test('should refuse a line with a key nobody declared, and an actor with no id where one is needed', () => {
    // Arrange / Act / Assert
    expect(CauseRecordSchema.safeParse({ ...line('stop', { kind: 'owner' }), extra: 1 }).success).toBe(false);
    expect(CauseRecordSchema.safeParse(line('stop', { kind: 'ferret' } as never)).success).toBe(false);
    expect(CauseRecordSchema.safeParse(line('stop', { kind: 'plugin', id: 'board' })).success).toBe(true);
  });
});
