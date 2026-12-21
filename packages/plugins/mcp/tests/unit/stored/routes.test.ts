import { describe, expect, test } from 'bun:test';
import type { ApiError, CallContext, RouteHandler } from '@ferretry/kernel/contract';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { McpServerAdded } from '../../../contract/index.ts';
import type { McpStoredList } from '../../../contract/stored.ts';
import { type StoredFeatureDeps, storedRoutes } from '../../../daemon/features/stored/index.ts';
import manifest from '../../../manifest.ts';
import { OWNER } from '../adopt/support.ts';

function composed() {
  const runtimes = fakeRuntimes();
  runtimes.setProfiles([{ name: 'work', layers: [], etag: 'work-1' }]);
  const items = new Map<string, Record<string, unknown>>([['acme', { command: 'npx', args: ['acme'] }]]);
  const published: { event: string; payload: unknown }[] = [];
  const kernel = {
    config: {
      collection: () => items,
      etag: async () => 'disk-1',
      fileState: () => ({ state: 'absent' }),
      writeAsCaller: async (_def: unknown, name: string, change: { patch: Record<string, unknown> }) => {
        items.set(name, { ...items.get(name), ...change.patch });
        return { kind: 'written', etag: 'e1', loosened: [] };
      },
    },
    redaction: {
      read: async (use: (scope: { text(value: string): string }) => string) => use({ text: value => value }),
    },
    events: {
      publish: (event: { name: string }, payload: unknown) => void published.push({ event: event.name, payload }),
    },
    paths: { checkDirectory: async () => ({ ok: true }) },
  };
  const routes = storedRoutes({
    kernel: kernel as unknown as StoredFeatureDeps['kernel'],
    runtimes: { current: () => runtimes },
  });
  return { routes, items, published };
}

const call = (body?: unknown, name = 'acme'): CallContext =>
  ({
    params: new URLSearchParams({ name }),
    governance: OWNER,
    request: { text: async () => JSON.stringify(body ?? {}) },
  }) as unknown as CallContext;

const answered = async (handler: RouteHandler, context: CallContext): Promise<unknown> => {
  const response = await handler(context);
  return JSON.parse(String((response as { body: unknown }).body));
};

describe('the stored server routes', () => {
  test('a read and a turn on: the answer, the file and the event', async () => {
    const { routes, items, published } = composed();
    const list = (await answered(routes['GET /v1/mcp/stored'], call())) as McpStoredList;
    const etag = list.servers[0]?.etag;
    const used = await answered(routes['POST /v1/mcp/stored/:name/use'], call({ etag, everywhere: true }));
    expect(used).toEqual({ name: 'acme', everywhere: true, profiles: [], held: [] });
    expect(items.get('acme')).toMatchObject({ everywhere: true, command: 'npx' });
    expect(published).toEqual([{ event: McpServerAdded.name, payload: { name: 'acme', scope: 'machine' } }]);
  });

  test('a changed item is refused with the one sentence', async () => {
    const { routes, items } = composed();
    const list = (await answered(routes['GET /v1/mcp/stored'], call())) as McpStoredList;
    items.set('acme', { command: 'npx', args: ['other'] });
    const error = (await answered(
      routes['POST /v1/mcp/stored/:name/use'],
      call({ etag: list.servers[0]?.etag, everywhere: true }),
    ).then(
      () => undefined,
      thrown => thrown,
    )) as ApiError;
    expect(error.status).toBe(409);
    expect(error.message).toBe('This changed since you looked. Read the list again.');
  });

  test('a change is logged under its own name, never as an add', () => {
    const use = manifest.actions.routes.find(entry => entry.key === 'POST /v1/mcp/stored/:name/use');
    expect(use?.audit as unknown).toEqual({ record: 'fleet.configured:mcp-stored-use' });
  });

  test('reading needs fleet use, changing needs fleet configure, and both are a person’s', () => {
    const route = (key: string) => manifest.actions.routes.find(entry => entry.key === key);
    expect(route('GET /v1/mcp/stored')).toMatchObject({
      caller: 'person',
      capability: { capability: 'fleet', axis: 'use' },
    });
    expect(route('POST /v1/mcp/stored/:name/use')).toMatchObject({
      caller: 'person',
      capability: { capability: 'fleet', axis: 'configure' },
    });
  });
});
