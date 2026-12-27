import { expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ClientSessionApi } from '../../../../cli/lib/client.ts';

const answering = (answer: () => unknown, calls: unknown[] = []): PluginClient => ({
  call: async <T>(key: string, init?: unknown): Promise<T> => {
    calls.push({ key, init });
    return (await answer()) as T;
  },
  subscribe: () => () => {},
});

const over = { asked: true, over: { since: '2026-12-24T23:00:00.000Z', lastWords: 'All five files are read.' } };

test('a wait renews its lease quietly for the one ferret and hands back the word', async () => {
  const calls: unknown[] = [];
  const api = new ClientSessionApi(answering(() => over, calls));
  expect(await api.waited('fern', 30)).toEqual(over as never);
  expect(await api.waited('fern', 30, new AbortController().signal)).toEqual(over as never);
  const call = {
    key: 'POST /v1/ferrets/:ferretId/waited',
    init: { params: { ferretId: 'fern' }, body: { forSeconds: 30 }, quiet: true },
  };
  expect(calls).toEqual([call, call]);
});

test('an answer that is not the word is refused, never read as "not over"', async () => {
  for (const answer of [{}, { asked: true }, { asked: false, over: null, more: 1 }, null])
    await expect(new ClientSessionApi(answering(() => answer)).waited('fern', 30)).rejects.toThrow();
});

test('a wait that is stopped does not hang on an answer that never comes', async () => {
  const stop = new AbortController();
  const waiting = new ClientSessionApi(answering(async () => await new Promise(() => {}))).waited(
    'fern',
    30,
    stop.signal,
  );
  stop.abort(new Error('stopped by the test'));
  await expect(waiting).rejects.toThrow();
});
