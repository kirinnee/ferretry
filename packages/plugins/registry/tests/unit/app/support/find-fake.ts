import type { z } from 'zod';
import {
  type RegistryFindAnswer,
  RegistryFindAnswerSchema,
  type RegistryFindItem,
  type RegistryFindList,
} from '../../../../contract/index.ts';
import type { RegistryClient } from '../../../../app/lib/registry-client.ts';

/** An item id the schema accepts: `fit_` and 22 URL-safe characters. */
export const itemId = (n: number): string => `fit_${String(n).padStart(22, 'A')}`;

export const item = (n: number, patch: Partial<RegistryFindItem> = {}): RegistryFindItem => ({
  id: itemId(n),
  kind: 'skill',
  name: `skill-${String(n)}`,
  summary: `Does thing ${String(n)}`,
  list: { id: 'mine', name: 'Mine', type: 'yours' },
  signed: true,
  installed: false,
  update: false,
  screens: false,
  ...patch,
});

export const list = (id: string, patch: Partial<RegistryFindList> = {}): RegistryFindList => ({
  id,
  name: id === 'mcp' ? 'MCP Registry' : 'Mine',
  type: id === 'mcp' ? 'public' : 'yours',
  state: 'ready',
  ...patch,
});

export const page = (
  items: readonly RegistryFindItem[],
  patch: Partial<RegistryFindAnswer> = {},
): RegistryFindAnswer => ({
  items: [...items],
  lists: [list('mine'), list('mcp')],
  indexing: false,
  ...patch,
});

export interface FindCall {
  readonly path: string;
  readonly query: URLSearchParams;
}

type Answer = RegistryFindAnswer | Error | Promise<RegistryFindAnswer>;

/**
 * A client that answers `GET /v1/registry-find` from a script and PARSES each answer with the contract's schema, as the
 * real client does, so a fake the schema would refuse fails the test. Any other path is a test bug.
 */
export function findClient(script: (call: FindCall, index: number) => Answer, opened?: (id: string) => unknown) {
  const calls: FindCall[] = [];
  const client = {
    request: async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
      const url = new URL(path, 'http://x.invalid');
      if (url.pathname.startsWith('/v1/registry-find/')) {
        if (opened === undefined) throw new Error('Registries declares no route for GET /v1/registry-find/:id');
        return schema.parse(opened(decodeURIComponent(url.pathname.split('/').at(-1) as string)));
      }
      if (url.pathname !== '/v1/registry-find') throw new Error(`unexpected ${path}`);
      const call = { path, query: url.searchParams };
      calls.push(call);
      const answered = await script(call, calls.length - 1);
      if (answered instanceof Error) throw answered;
      return schema.parse(RegistryFindAnswerSchema.parse(answered));
    },
  } as unknown as RegistryClient;
  return { client, calls };
}
