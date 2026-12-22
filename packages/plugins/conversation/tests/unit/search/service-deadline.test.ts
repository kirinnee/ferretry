import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { installManualClock, type ManualClock } from '@ferretry/app/testing';
import { nextTurn } from '../../support/app/page-clock.ts';
import { workRedaction } from '../../../daemon/search/adapters/redaction.ts';
import { WorkSearchService } from '../../../daemon/search/lib/service.ts';
import type { WorkSource } from '../../../contract/index.ts';
import { askWork, FakeSource, IndexedSource, NOW_MS, query, taskWork } from '../../support/work.ts';
import type { Deadline } from '@ferretry/std';

let clock: ManualClock | null = null;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(() => {
  clock?.restore();
  clock = null;
});

/** A call's answer once its 60 ms budget ran out on the manual clock: it must come then, as it would in real time. */
const answered = async <T>(work: Promise<T>): Promise<T> => {
  let over = false;
  const outcome = work.finally(() => {
    over = true;
  });
  outcome.catch(() => undefined);
  for (let spent = 0; spent < 500 && !over; spent += 20) {
    clock?.advance(20);
    await nextTurn();
  }
  if (!over) throw new Error('still pending');
  return await outcome;
};

/** The service, with every call it answers driven past its budget. */
const driven = (service: WorkSearchService): WorkSearchService => {
  const { search, related } = service;
  service.search = (...args) => answered(search.apply(service, args));
  service.related = (...args) => answered(related.apply(service, args));
  return service;
};

const ready = () => new IndexedSource('board', 'card', [taskWork({ id: 'F1', title: 'Quartz plan' })]);

// The production adapter opens the scope asynchronously, just as Vault does for declared sources.
const serviceWith = (read: Parameters<typeof workRedaction>[0]['read'], sources: readonly WorkSource[] = [ready()]) =>
  driven(
    new WorkSearchService({
      sources,
      redaction: workRedaction({ read }),
      now: () => NOW_MS,
      warn: () => undefined,
      budgetMs: 60,
    }),
  );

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
    driven(
      new WorkSearchService({
        sources: options.sources ?? [asks()],
        redaction: workRedaction({
          read: options.read ?? (async work => await work({ text: (text: string) => text } as never)),
        }),
        now: () => NOW_MS,
        warn: () => undefined,
        budgetMs: 60,
        ...(options.readsAskWhole === undefined ? {} : { readsAskWhole: options.readsAskWhole }),
      }),
    );

  test('an index that is not ready in time answers no match, by the budget', async () => {
    const gate = Promise.withResolvers<void>();
    const hung = asks();
    hung.list = async () => {
      await gate.promise;
      return [];
    };
    const service = relatedWith({ sources: [hung] });
    try {
      expect(await service.related(request)).toEqual({ matches: [] });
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
      expect(await service.related(request)).toEqual({ matches: [] });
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
      expect(await service.related(request, { ferret: 'sub' })).toEqual({ matches: [] });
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
    expect(await service.related(request, { ferret: 'sub' })).toEqual({ matches: [] });
    // Every ask was asked about under the very same deadline: the budget of the whole call, never one per ask.
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(1);
  });
});
