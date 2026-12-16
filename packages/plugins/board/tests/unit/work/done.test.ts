import { describe, expect, test } from 'bun:test';
import { isDone, makeMilestone } from '../../../contract/index.ts';

describe('isDone: find-out', () => {
  test.each(['answered', 'inconclusive', 'fanned-out'] as const)('%s is done', outcome => {
    expect(isDone('find-out', { outcome })).toBe(true);
  });

  test('open is not done', () => {
    expect(isDone('find-out', { outcome: 'open' })).toBe(false);
  });
});

describe('isDone: make', () => {
  test('built and no proof check is done', () => {
    expect(isDone('make', { built: true, proven: false, hasProvenCheck: false })).toBe(true);
  });

  test('not built is not done', () => {
    expect(isDone('make', { built: false, proven: false, hasProvenCheck: false })).toBe(false);
  });

  test('built but not proven, with a proof check, is not done', () => {
    expect(isDone('make', { built: true, proven: false, hasProvenCheck: true })).toBe(false);
  });

  test('built and proven, with a proof check, is done', () => {
    expect(isDone('make', { built: true, proven: true, hasProvenCheck: true })).toBe(true);
  });

  test('proven without built is a mistaken record and is not done', () => {
    expect(isDone('make', { built: false, proven: true, hasProvenCheck: true })).toBe(false);
  });

  test('milestones: none, built, proven', () => {
    expect(makeMilestone({ built: false, proven: false, hasProvenCheck: true })).toBeNull();
    expect(makeMilestone({ built: true, proven: false, hasProvenCheck: true })).toBe('built');
    expect(makeMilestone({ built: true, proven: true, hasProvenCheck: true })).toBe('proven');
    expect(makeMilestone({ built: true, proven: true, hasProvenCheck: false })).toBe('built');
  });
});

describe('isDone: act', () => {
  test('every step checked is done', () => {
    expect(isDone('act', { steps: [{ checked: true }, { checked: true }] })).toBe(true);
  });

  test('one step unchecked is not done', () => {
    expect(isDone('act', { steps: [{ checked: true }, { checked: false }] })).toBe(false);
  });

  test('no steps is not done: nothing was checked', () => {
    expect(isDone('act', { steps: [] })).toBe(false);
  });
});

describe('isDone: watch', () => {
  test.each(['passed', 'stopped'] as const)('a window that %s is done', window => {
    expect(isDone('watch', { window })).toBe(true);
  });

  test('a running window is not done', () => {
    expect(isDone('watch', { window: 'running' })).toBe(false);
  });
});
