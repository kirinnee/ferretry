/**
 * `GET /v1/board/history` on the whole daemon half over the test host and a real worker: the answer the app's Log reads, the
 * same for a ferret caller as for the owner (it is a read of public tasks and the same grant as the Find), and a query that is
 * not usable is a 400 that says which field.
 */
import { describe, expect, it } from 'bun:test';
import { ProjectHistoryPageSchema } from '../../../contract/index.ts';
import { as, boot, makeTask } from './harness.ts';

describe('GET /v1/board/history', () => {
  it('should answer the page of what happened to a public task, newest first, the same to the owner and to a ferret', async () => {
    const { host } = await boot();
    const task = await makeTask(host, { title: 'Badge colour' });
    const second = await makeTask(host, { title: 'Footer links' });

    const owner = await host.request('GET', '/v1/board/history', { headers: as('owner') });
    expect(owner.status).toBe(200);
    const page = ProjectHistoryPageSchema.parse(owner.json());
    expect(page.next).toBeNull();
    expect(page.entries.map(entry => [entry.task, entry.title, entry.event.type])).toEqual([
      [second.id, 'Footer links', 'created'],
      [task.id, 'Badge colour', 'created'],
    ]);
    expect(owner.headers.get('cache-control')).toContain('no-store');

    const ferret = await host.request('GET', '/v1/board/history', { headers: as('ferret:f1') });
    expect(ferret.status).toBe(200);
    expect(ProjectHistoryPageSchema.parse(ferret.json())).toEqual(page);
  });

  it('should page by the cursor it names, and refuse a cursor made for another listing', async () => {
    const { host } = await boot();
    await makeTask(host, { title: 'One' });
    await makeTask(host, { title: 'Two' });
    const headers = as('owner');
    const first = ProjectHistoryPageSchema.parse(
      (await host.request('GET', '/v1/board/history', { headers, query: { limit: '1' } })).json(),
    );
    expect(first.entries).toHaveLength(1);
    expect(first.next).not.toBeNull();
    const second = ProjectHistoryPageSchema.parse(
      (
        await host.request('GET', '/v1/board/history', { headers, query: { limit: '1', before: first.next ?? '' } })
      ).json(),
    );
    expect(second.entries.map(entry => entry.title)).toEqual(['One']);
    expect(second.next).toBeNull();
    const other = await host.request('GET', '/v1/board/history', {
      headers,
      query: { topic: 'A9', before: first.next ?? '' },
    });
    expect(other.status).toBe(400);
  });

  it('should answer a topic nobody runs on with an empty page', async () => {
    const { host } = await boot();
    await makeTask(host);
    const answered = await host.request('GET', '/v1/board/history', { headers: as('owner'), query: { topic: '^A12' } });
    expect(answered.status).toBe(200);
    expect(ProjectHistoryPageSchema.parse(answered.json()).entries).toEqual([]);
  });

  it('should refuse a query that is not usable with a 400 naming the field', async () => {
    const { host } = await boot();
    for (const [query, field] of [
      [{ limit: '0' }, 'limit'],
      [{ limit: '51' }, 'limit'],
      [{ topic: 'F12' }, 'topic'],
      [{ project: 'not-a-project' }, 'project'],
      [{ before: '' }, ''],
    ] as const) {
      const answered = await host.request('GET', '/v1/board/history', { headers: as('owner'), query });
      if (field === '') {
        // A field given empty is a field not given.
        expect(answered.status).toBe(200);
        continue;
      }
      expect(answered.status).toBe(400);
      expect(answered.body).toContain(`the history query is not usable: ${field}`);
    }
  });
});
