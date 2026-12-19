import { afterEach, describe, expect, test } from 'bun:test';
import { interact, type Mounted, mount } from '@ferretry/app/testing';
import { BoardReadError } from '../../../app/lib/board-client.ts';
import { fetchProjectHistory } from '../../../app/lib/project-history-client.ts';
import { fetchProjectHistory as publicFetch, useProjectHistory as publicHook } from '../../../app/index.ts';
import { type ProjectHistoryView, useProjectHistory } from '../../../app/hooks/use-project-history.ts';
import { PROJECT_ID, entry } from './fixtures.ts';

const AT = '2026-12-19T10:00:00.000Z';
const refusal = (status: number, message: string): Error => Object.assign(new Error(message), { status });
const pageOf = (ids: readonly string[], next: string | null) => ({
  v: 1,
  entries: ids.map((id, at) => entry(id, 1, `2026-12-19T10:00:0${at}.000Z`)),
  next,
});

/** A client whose history answers come from `answer(query)`. */
const clientOf = (answer: (query: Record<string, string>) => unknown) => {
  const asked: { route: string; query: Record<string, string> }[] = [];
  return {
    asked,
    call: (async (route: string, init: { query?: Record<string, string> } = {}) => {
      asked.push({ route, query: init.query ?? {} });
      return await answer(init.query ?? {});
    }) as never,
  };
};
const flush = async () => {
  for (let turn = 0; turn < 6; turn++) await new Promise<void>(resolve => setTimeout(resolve, 0));
};

describe('the board\u2019s public app export', () => {
  test('hands another plugin the history read and its hook', () => {
    expect(publicFetch).toBe(fetchProjectHistory);
    expect(publicHook).toBe(useProjectHistory);
  });
});

describe('fetchProjectHistory', () => {
  test('asks for the fields given, as text, and parses the page', async () => {
    const client = clientOf(() => pageOf(['F1'], 'CUR'));
    const page = await fetchProjectHistory(client, { project: PROJECT_ID, topic: 'A12', limit: 5, before: undefined });
    expect(client.asked).toEqual([
      { route: 'GET /v1/board/history', query: { project: PROJECT_ID, topic: 'A12', limit: '5' } },
    ]);
    expect(page.entries[0]?.task).toBe('F1');
    expect(page.next).toBe('CUR');
  });

  test('a refusal is a BoardReadError that keeps the status; an answer that is not a page is an error', async () => {
    const refused = clientOf(() => {
      throw refusal(400, 'the history query is not usable: topic');
    });
    const error = (await fetchProjectHistory(refused, {}).catch((reason: unknown) => reason)) as BoardReadError;
    expect(error).toBeInstanceOf(BoardReadError);
    expect(error.status).toBe(400);
    await expect(
      fetchProjectHistory(
        clientOf(() => ({ v: 9 })),
        {},
      ),
    ).rejects.toThrow();
  });
});

describe('useProjectHistory', () => {
  let view: Mounted | null = null;
  afterEach(async () => {
    await view?.unmount();
    view = null;
  });

  const probe = (client: never, seen: { view?: ProjectHistoryView }, scope: { project?: never; topic?: string } = {}) =>
    function Probe() {
      seen.view = useProjectHistory(client, scope);
      return null;
    };

  test('reads the first page, then the one after it on loadMore, and says when there is no more', async () => {
    const client = clientOf(query => (query.before === undefined ? pageOf(['F3', 'F2'], 'CUR') : pageOf(['F1'], null)));
    const seen: { view?: ProjectHistoryView } = {};
    const Probe = probe(client as never, seen, { topic: '^A3' });
    view = await mount(<Probe />);
    await interact(flush);
    expect(seen.view?.status).toBe('ready');
    expect(seen.view?.entries.map(each => each.task)).toEqual(['F3', 'F2']);
    expect(seen.view?.hasMore).toBe(true);
    await interact(async () => {
      seen.view?.loadMore();
      seen.view?.loadMore();
    });
    await interact(flush);
    expect(seen.view?.entries.map(each => each.task)).toEqual(['F3', 'F2', 'F1']);
    expect(seen.view?.hasMore).toBe(false);
    expect(seen.view?.loadingMore).toBe(false);
    // One page, then one more: a second tap while it read, and one with nothing left, send nothing.
    await interact(async () => seen.view?.loadMore());
    expect(client.asked.map(each => each.query)).toEqual([{ topic: '^A3' }, { topic: '^A3', before: 'CUR' }]);
  });

  test('a refused first read is a state with its sentence, and reload reads it again', async () => {
    let fail = true;
    const client = clientOf(() => {
      if (fail) throw refusal(503, 'the board is busy');
      return pageOf(['F1'], null);
    });
    const seen: { view?: ProjectHistoryView } = {};
    const Probe = probe(client as never, seen);
    view = await mount(<Probe />);
    await interact(flush);
    expect(seen.view?.status).toBe('error');
    expect(seen.view?.error).toBe('the board is busy');
    expect(seen.view?.entries).toEqual([]);
    // Nothing to load while it is in error.
    await interact(async () => seen.view?.loadMore());
    fail = false;
    await interact(async () => seen.view?.reload());
    await interact(flush);
    expect(seen.view?.status).toBe('ready');
    expect(seen.view?.entries.map(each => each.task)).toEqual(['F1']);
  });

  test('a refused loadMore keeps what was read and says why', async () => {
    const client = clientOf(query => {
      if (query.before !== undefined) throw refusal(400, 'the cursor is not one this listing issued');
      return pageOf(['F2'], 'CUR');
    });
    const seen: { view?: ProjectHistoryView } = {};
    const Probe = probe(client as never, seen);
    view = await mount(<Probe />);
    await interact(flush);
    await interact(async () => seen.view?.loadMore());
    await interact(flush);
    expect(seen.view?.status).toBe('error');
    expect(seen.view?.error).toBe('the cursor is not one this listing issued');
    expect(seen.view?.entries.map(each => each.task)).toEqual(['F2']);
    expect(seen.view?.loadingMore).toBe(false);
  });

  test('an answer that arrives after the scope changed is dropped', async () => {
    const releases: (() => void)[] = [];
    const client = clientOf(
      query =>
        new Promise(resolve => {
          releases.push(() => resolve(pageOf([query.topic === 'A1' ? 'F1' : 'F2'], null)));
        }),
    );
    const seen: { view?: ProjectHistoryView } = {};
    const First = probe(client as never, seen, { topic: 'A1' });
    view = await mount(<First />);
    const Second = probe(client as never, seen, { topic: 'A2' });
    await view.unmount();
    view = await mount(<Second />);
    await interact(async () => {
      for (const release of releases) release();
    });
    await interact(flush);
    expect(seen.view?.entries.map(each => each.task)).toEqual(['F2']);
  });

  test('a scope with nothing in it reads every project', async () => {
    const client = clientOf(() => pageOf([], null));
    const seen: { view?: ProjectHistoryView } = {};
    const Probe = function Probe() {
      seen.view = useProjectHistory(client as never);
      return null;
    };
    view = await mount(<Probe />);
    await interact(flush);
    expect(client.asked[0]?.query).toEqual({});
    expect(seen.view?.status).toBe('ready');
    expect(seen.view?.hasMore).toBe(false);
  });
});

void AT;
