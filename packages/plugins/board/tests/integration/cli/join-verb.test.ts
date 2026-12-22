import { describe, expect, test } from 'bun:test';
import { run } from './harness.ts';

const route = 'GET /v1/board/work/join/:taskId';
const report = {
  at: '2026-12-20T10:00:00.000Z',
  intent: 'F3',
  refused: [],
  units: [],
  invalidations: [],
  waits: [],
  clashes: [],
  trains: [],
  approval: 'lead',
};

describe('the registered board join verb', () => {
  test('should show the preview through the real CLI half and make only a read', async () => {
    const result = await run('board join', {
      args: ['&F3'],
      options: { replaces: 'F1', reason: 'new goal' },
      answers: { [route]: report },
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain('Join preview for &F3');
    expect(result.calls).toEqual([
      { route, init: { params: { taskId: 'F3' }, query: { replaces: 'F1', reason: 'new goal' } } },
    ]);
  });
  test('should support JSON and refuse a missing intent without making a request', async () => {
    const json = await run('board join', { args: ['F3'], options: { json: true }, answers: { [route]: report } });
    expect(JSON.parse(json.out)).toEqual(report);
    const invalid = await run('board join');
    expect(invalid.code).toBe(1);
    expect(invalid.calls).toEqual([]);
  });
});
