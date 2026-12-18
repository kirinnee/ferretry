import { describe, expect, test } from 'bun:test';
import { workRedaction } from '../../../daemon/search/adapters/redaction.ts';
import { WorkSearchService } from '../../../daemon/search/lib/service.ts';
import type { WorkSource } from '../../../contract/index.ts';
import { FakeSource, IndexedSource, NOW_MS, query, taskWork } from '../../support/work.ts';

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
