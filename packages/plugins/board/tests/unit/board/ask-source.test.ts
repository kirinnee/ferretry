import { describe, expect, test } from 'bun:test';
import { as, boot, makeTask } from '../../integration/daemon/harness.ts';

/** Lead data-loss gap: a task keeps where its ask was said (today's `ask.source`), stored and served. */
describe('a card’s ask source', () => {
  test('is stored with the ask text and read back as it was said', async () => {
    const { host, store } = await boot();
    const made = await makeTask(host, { ask: { text: 'Make the badge green.', source: 'owner (ask ^A3)' } });

    const stored = await store.get(made.id as never);
    expect(stored?.ask).toEqual({ text: 'Make the badge green.', source: 'owner (ask ^A3)' });
    const read = await host.request('GET', `/v1/board/tasks/${made.id}`, { headers: as('owner') });
    expect(read.json<{ task: { ask: { source: string } } }>().task.ask.source).toBe('owner (ask ^A3)');
  });
});
