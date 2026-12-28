import { describe, expect, test } from 'bun:test';
import { cutAt, NO_MATCHES, searchLog } from '../../../app/features/ci-run/log-search.ts';

const step = (text: string) => ({ name: 'Run', failed: false, text });

describe('searching a job’s log', () => {
  test('finds each line once, small and big letters alike, step by step', () => {
    const steps = [step('Pump on\npump PUMP\nquiet'), step(''), step('quiet\n\nthe pump')];
    expect(searchLog(steps, ' pump ')).toEqual({
      found: [
        { step: 0, line: 0 },
        { step: 0, line: 1 },
        { step: 2, line: 2 },
      ],
      more: false,
    });
    expect(searchLog(steps, 'hose').found).toEqual([]);
    expect(searchLog(steps, '  ')).toBe(NO_MATCHES);
  });

  test('stops at its bound and says there are more; exactly the bound is not more', () => {
    const steps = [step('x\nx\nx')];
    expect(searchLog(steps, 'x', 2)).toEqual({ found: [0, 1].map(line => ({ step: 0, line })), more: true });
    expect(searchLog(steps, 'x', 3).more).toBe(false);
  });

  test('a word on every line of a very long log is found within its bound', () => {
    const found = searchLog([step('error here\n'.repeat(300_000))], 'error');
    expect([found.found.length, found.more]).toEqual([2_000, true]);
  });
});

describe('marking what was found in a line', () => {
  test('every second part is a match, and the parts are the line', () => {
    expect(cutAt('Pump the pump', 'pump')).toEqual(['', 'Pump', ' the ', 'pump', '']);
    expect(cutAt('quiet', 'pump')).toEqual(['quiet']);
    expect(cutAt('quiet', ' ')).toEqual(['quiet']);
  });
  test('a line whose small letters have another length stays unmarked', () => {
    expect(cutAt('İ pump', 'pump')).toEqual(['İ pump']);
  });
});
