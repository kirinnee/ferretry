import { expect, test } from 'bun:test';
import { workRedaction } from '../../../daemon/search/adapters/redaction.ts';
import { WorkSearchService } from '../../../daemon/search/lib/service.ts';
import { IndexedSource, NOW_MS, query, taskWork } from '../../support/work.ts';

const ready = () => new IndexedSource('board', 'card', [taskWork({ id: 'F1', title: 'Quartz plan' })]);

test('the production display scope answers incomplete inside 100 ms with a 60 ms budget, even when it never opens', async () => {
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const service = new WorkSearchService({
    sources: [ready()],
    redaction: workRedaction({
      read: async work => {
        entered.resolve();
        await gate.promise;
        return await work({ text: (text: string) => text } as never);
      },
    }),
    now: () => NOW_MS,
    warn: () => undefined,
    budgetMs: 60,
  });
  const started = performance.now();
  const response = service.search(query('quartz'));
  try {
    await entered.promise;
    const answer = await response;
    expect(performance.now() - started).toBeLessThan(100);
    expect(answer).toMatchObject({ hits: [], total: 0, partial: true });
  } finally {
    gate.resolve();
  }
});

test('an ungated production display scope returns F1 under the same budget', async () => {
  const service = new WorkSearchService({
    sources: [ready()],
    redaction: workRedaction({ read: async work => await work({ text: (text: string) => text } as never) }),
    now: () => NOW_MS,
    warn: () => undefined,
    budgetMs: 60,
  });
  expect((await service.search(query('quartz'))).hits.map(hit => hit.id)).toEqual(['F1']);
});
