import { describe, expect, it } from 'bun:test';
import { readDropped, readSnoozed, snoozedLaneCounts } from '../../daemon/adapters/store/snoozed-lanes.ts';

const NOW = Date.parse('2026-12-16T00:00:00.000Z');

describe('snoozedLaneCounts', () => {
  it('counts each stored lane snoozes that still hold, and drops a woken or empty one', () => {
    const counts = snoozedLaneCounts(
      [
        { lane: 'implement', until: '2099-01-01T00:00:00.000Z' },
        { lane: 'implement', until: '2098-01-01T00:00:00.000Z' },
        { lane: 'review', until: '2099-01-01T00:00:00.000Z' },
        { lane: 'implement', until: '2026-12-01T00:00:00.000Z' },
        { lane: 'implement', until: null },
      ],
      NOW,
    );
    expect(counts).toEqual({ implement: 2, review: 1 });
  });
});

describe('readSnoozed', () => {
  const project = '00000000-0000-4000-8000-000000000001' as never;
  it('counts the rows the page answers and asks once, for the project', async () => {
    const asked: unknown[][] = [];
    const db = {
      page: async (_sql: string, params?: readonly unknown[]) => {
        asked.push([...(params ?? [])]);
        return { ok: true as const, value: [{ lane: 'implement', until: '2099-01-01T00:00:00.000Z' }] as never };
      },
    };
    const answer = await readSnoozed(db as never, project, NOW);
    expect(answer).toEqual({ ok: true, value: { implement: 1 } });
    expect(asked).toEqual([[project]]);
  });

  it('answers the failure of the page as it is', async () => {
    const failure = { ok: false as const, error: { kind: 'failed' as const, message: 'worker gone' } };
    const answer = await readSnoozed({ page: async () => failure } as never, project, NOW);
    expect(answer).toBe(failure);
  });
});

describe('readDropped', () => {
  const project = '00000000-0000-4000-8000-000000000001' as never;
  it('keys the rows the page answers by lane and asks once, for the project', async () => {
    const asked: unknown[][] = [];
    const db = {
      page: async (_sql: string, params?: readonly unknown[]) => {
        asked.push([...(params ?? [])]);
        return {
          ok: true as const,
          value: [
            { lane: 'implement', n: 2 },
            { lane: 'closed', n: 1 },
          ] as never,
        };
      },
    };
    const answer = await readDropped(db as never, project);
    expect(answer).toEqual({ ok: true, value: { implement: 2, closed: 1 } });
    expect(asked).toEqual([[project]]);
  });

  it('answers the failure of the page as it is', async () => {
    const failure = { ok: false as const, error: { kind: 'failed' as const, message: 'worker gone' } };
    const answer = await readDropped({ page: async () => failure } as never, project);
    expect(answer).toBe(failure);
  });
});
