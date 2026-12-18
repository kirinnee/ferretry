import { describe, expect, test } from 'bun:test';
import { workRedaction } from '../../../daemon/search/adapters/redaction.ts';
import { WorkSearchService } from '../../../daemon/search/lib/service.ts';
import type { WorkSource } from '../../../contract/index.ts';
import { askWork, FakeSource, IndexedSource, NOW_MS, query, taskWork } from '../../support/work.ts';
import type { Deadline } from '@ferretry/std';

const ready = () => new IndexedSource('board', 'card', [taskWork({ id: 'F1', title: 'Quartz plan' })]);

// The production adapter opens the scope asynchronously, just as Vault does for declared sources.
const serviceWith = (read: Parameters<typeof workRedaction>[0]['read'], sources: readonly WorkSource[] = [ready()]) =>
  new WorkSearchService({
    sources,
    redaction: workRedaction({ read }),
    now: () => NOW_MS,
    warn: () => undefined,
    budgetMs: 60,
  });

describe('one service deadline', () => {
  test('a gated display scope fails closed by 60 ms even with a ready indexed source', async () => {
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const service = serviceWith(async work => {
      entered.resolve();
      await gate.promise;
      return await work({ text: (text: string) => text } as never);
    });
    const response = service.search(query('quartz'));
    try {
      await entered.promise;
      const answer = await response;
      expect(answer).toMatchObject({ hits: [], total: 0, partial: true });
      expect(answer).not.toHaveProperty('next');
    } finally {
      gate.resolve();
    }
  });

  test('an ungated display scope returns F1 from the same ready source', async () => {
    const service = serviceWith(async work => await work({ text: (text: string) => text } as never));
    const answer = await service.search(query('quartz'));
    expect(answer.hits.map(hit => hit.id)).toEqual(['F1']);
    expect(answer).not.toHaveProperty('partial');
  });

  test('a late display preserves building status and hides older counts without exposing any text', async () => {
    const gate = Promise.withResolvers<void>();
    const source = ready();
    source.found = { works: [], more: false, partial: true, building: true };
    const service = serviceWith(
      async work => {
        await gate.promise;
        return await work({ text: (text: string) => text } as never);
      },
      [source],
    );
    try {
      expect(await service.search(query('quartz', { all: false }))).toMatchObject({
        hits: [],
        total: 0,
        olderHidden: 0,
        partial: true,
        building: true,
      });
    } finally {
      gate.resolve();
    }
  });

  test('a gated whole store call contributes no hits while the ready store is returned', async () => {
    const gate = Promise.withResolvers<void>();
    const late = new IndexedSource('late', 'card', [taskWork({ id: 'F2', title: 'Quartz late' })]);
    const find = late.search.bind(late);
    late.search = async request => {
      await gate.promise;
      return await find(request);
    };
    const service = serviceWith(async work => await work({ text: (text: string) => text } as never), [ready(), late]);
    try {
      const answer = await service.search(query('quartz'));
      expect(answer).toMatchObject({ hits: [{ id: 'F1' }], partial: true });
    } finally {
      gate.resolve();
    }
  });

  test('a gated excerpt cannot hold the displayed answer beyond the deadline', async () => {
    const gate = Promise.withResolvers<void>();
    const source = ready();
    source.excerpts = async () => {
      await gate.promise;
      return new Map();
    };
    const service = serviceWith(async work => await work({ text: (text: string) => text } as never), [source]);
    try {
      const answer = await service.search(query('quartz'));
      expect(answer.hits.map(hit => hit.id)).toEqual(['F1']);
    } finally {
      gate.resolve();
    }
  });

  test('a legacy listing that never finishes cannot hold the indexed store past the deadline', async () => {
    const gate = Promise.withResolvers<void>();
    const legacy = new FakeSource('legacy', []);
    legacy.list = async () => {
      await gate.promise;
      return [];
    };
    const service = serviceWith(async work => await work({ text: (text: string) => text } as never), [ready(), legacy]);
    try {
      expect(await service.search(query('quartz'))).toMatchObject({ hits: [{ id: 'F1' }], partial: true });
    } finally {
      gate.resolve();
      await service.settled();
    }
  });
});

describe('the related check has one deadline too', () => {
  const asks = () => new FakeSource('asks', [askWork({ id: 'A1', title: 'Relay carrier plan' })]);
  const request = { kind: 'card', title: 'Relay carrier plan' } as const;
  const relatedWith = (
    options: {
      readonly read?: Parameters<typeof workRedaction>[0]['read'];
      readonly sources?: readonly WorkSource[];
      readonly readsAskWhole?: (id: string, title: string, ferret: string, deadline: Deadline) => Promise<boolean>;
    } = {},
  ) =>
    new WorkSearchService({
      sources: options.sources ?? [asks()],
      redaction: workRedaction({
        read: options.read ?? (async work => await work({ text: (text: string) => text } as never)),
      }),
      now: () => NOW_MS,
      warn: () => undefined,
      budgetMs: 60,
      ...(options.readsAskWhole === undefined ? {} : { readsAskWhole: options.readsAskWhole }),
    });
  const within = async <T>(work: Promise<T>, ms: number): Promise<T> =>
    await Promise.race([
      work,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('still pending')), ms)),
    ]);

  test('an index that is not ready in time answers no match, by the budget', async () => {
    const gate = Promise.withResolvers<void>();
    const hung = asks();
    hung.list = async () => {
      await gate.promise;
      return [];
    };
    const service = relatedWith({ sources: [hung] });
    try {
      expect(await within(service.related(request), 500)).toEqual({ matches: [] });
    } finally {
      gate.resolve();
      await service.settled();
    }
  });

  test('a display read that never opens answers no match, by the budget', async () => {
    const gate = Promise.withResolvers<void>();
    let hold = false;
    const service = relatedWith({
      read: async work => {
        if (hold) await gate.promise;
        return await work({ text: (text: string) => text } as never);
      },
    });
    expect((await service.related(request)).matches.map(match => match.hit.id)).toEqual(['A1']);
    hold = true;
    try {
      expect(await within(service.related(request), 500)).toEqual({ matches: [] });
    } finally {
      gate.resolve();
    }
  });

  test('an ask that cannot be read in time is not offered to a ferret, and the answer is not held', async () => {
    const gate = Promise.withResolvers<void>();
    let seen: Deadline | undefined;
    const service = relatedWith({
      readsAskWhole: async (_id, _title, _ferret, deadline) => {
        seen = deadline;
        await gate.promise;
        return true;
      },
    });
    try {
      expect(await within(service.related(request, { ferret: 'sub' }), 500)).toEqual({ matches: [] });
      expect(seen?.remainingMs()).toBeLessThanOrEqual(60);
    } finally {
      gate.resolve();
    }
  });

  test('the budget is ONE for the whole call: many slow asks do not add up', async () => {
    const many = new FakeSource(
      'asks',
      ['A1', 'A2', 'A3', 'A4', 'A5'].map(id => askWork({ id, title: 'Relay carrier plan' })),
    );
    const seen: Deadline[] = [];
    const service = relatedWith({
      sources: [many],
      readsAskWhole: async (_id, _title, _ferret, deadline) => {
        seen.push(deadline);
        return await new Promise<boolean>(() => undefined);
      },
    });
    expect(await within(service.related(request, { ferret: 'sub' }), 500)).toEqual({ matches: [] });
    // Every ask was asked about under the very same deadline: the budget of the whole call, never one per ask.
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(1);
  });
});
