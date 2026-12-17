import { describe, expect, test } from 'bun:test';
import { type CauseRecord, CauseRecordSchema, ownerStopOf, stickyStopSentence } from '../../../contract/causes.ts';
import { ferretId, T0 } from '../../../contract/testing/index.ts';

const line = (act: CauseRecord['act'], actor: CauseRecord['actor'], at = T0): CauseRecord => ({
  at,
  act,
  actor,
  reason: 'because',
  bootId: 'boot-1',
});

describe('the owner stop that holds', () => {
  test('should hold when the owner stopped it last', () => {
    // Arrange
    const stop = line('stop', { kind: 'owner' });

    // Act / Assert
    expect(ownerStopOf([line('start', { kind: 'owner' }), stop])).toBe(stop);
  });

  test('should be lifted by the owner starting or reviving it again', () => {
    // Arrange / Act / Assert
    expect(ownerStopOf([line('stop', { kind: 'owner' }), line('revive', { kind: 'owner' })])).toBeUndefined();
  });

  test('should not be moved by anyone else, either way', () => {
    // Arrange
    const stop = line('stop', { kind: 'owner' });
    const others = [
      line('stop', { kind: 'warden' }),
      line('revive', { kind: 'ferret', id: ferretId('lead') }),
      line('start', { kind: 'daemon' }),
    ];

    // Act / Assert
    expect(ownerStopOf([stop, ...others])).toBe(stop);
    expect(ownerStopOf([line('start', { kind: 'owner' }), ...others])).toBeUndefined();
  });

  test('should hold nothing for a ferret with no cause on record', () => {
    // Arrange / Act / Assert
    expect(ownerStopOf([])).toBeUndefined();
  });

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
