import { describe, expect, test } from 'bun:test';
import {
  ClientProjectHistoryGateway,
  ProjectHistoryCommand,
  type ProjectHistoryFlags,
  type ProjectHistoryGateway,
} from '../../../cli/lib/project-history.ts';
import type { ProjectHistoryPage } from '../../../contract/index.ts';
import { PROJECT_ID, entry } from './fixtures.ts';

const AT = '2026-12-19T10:00:00.000Z';
const flags = (over: Partial<ProjectHistoryFlags> = {}): ProjectHistoryFlags => ({
  project: undefined,
  topic: undefined,
  before: undefined,
  limit: undefined,
  json: false,
  ...over,
});

const run = async (page: ProjectHistoryPage, given: ProjectHistoryFlags) => {
  const asked: object[] = [];
  const lines: string[] = [];
  const gateway: ProjectHistoryGateway = {
    history: async query => {
      asked.push(query);
      return page;
    },
  };
  await new ProjectHistoryCommand(
    gateway,
    { success: line => lines.push(line), diagnostic: line => lines.push(line) },
    'fy',
  ).run(given);
  return { asked, lines };
};

describe('fy board history', () => {
  test('prints one plain line a task: time, &id, title and what happened, in the one wording of events', async () => {
    const page = {
      v: 1 as const,
      entries: [entry('F2', 1, AT), entry('F1', 1, '2026-12-18T09:00:00.000Z')],
      next: null,
    };
    const { lines } = await run(page, flags());
    expect(lines).toEqual([
      `${AT} &F2 title of F2: created in todo`,
      '2026-12-18T09:00:00.000Z &F1 title of F1: created in todo',
    ]);
  });

  test('says so when there is nothing, and names the next page’s command when there is one', async () => {
    expect((await run({ v: 1, entries: [], next: null }, flags())).lines).toEqual(['no history yet']);
    const { lines } = await run({ v: 1, entries: [entry('F1', 1, AT)], next: 'CUR' }, flags());
    expect(lines.at(-1)).toBe('more: fy board history --before CUR');
  });

  test('sends only the flags that were given', async () => {
    const empty = { v: 1 as const, entries: [], next: null };
    expect((await run(empty, flags())).asked).toEqual([{}]);
    expect((await run(empty, flags({ project: PROJECT_ID, topic: '^A12', before: 'CUR', limit: '5' }))).asked).toEqual([
      { project: PROJECT_ID, topic: '^A12', before: 'CUR', limit: '5' },
    ]);
  });

  test('--json prints the page as the daemon answered it', async () => {
    const page = { v: 1 as const, entries: [entry('F1', 1, AT)], next: 'CUR' };
    const { lines } = await run(page, flags({ json: true }));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual(page);
  });
});

describe('the gateway', () => {
  test('calls the route with the fields given as text, and parses the answer', async () => {
    const calls: { route: string; init: unknown }[] = [];
    const gateway = new ClientProjectHistoryGateway({
      call: (async (route: string, init: unknown) => {
        calls.push({ route, init });
        return { v: 1, entries: [entry('F1', 1, AT)], next: null };
      }) as never,
    });
    const page = await gateway.history({ topic: 'A12', limit: 5, project: undefined });
    expect(calls).toEqual([{ route: 'GET /v1/board/history', init: { query: { topic: 'A12', limit: '5' } } }]);
    expect(page.entries).toHaveLength(1);
  });

  test('refuses an answer that is not a page', async () => {
    const gateway = new ClientProjectHistoryGateway({ call: (async () => ({ v: 2 })) as never });
    await expect(gateway.history({})).rejects.toThrow();
  });
});
