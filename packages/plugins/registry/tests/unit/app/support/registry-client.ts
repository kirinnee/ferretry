import type { RegistryClient } from '../../../../app/lib/registry-client.ts';

type Handler = (body: unknown) => unknown;

interface FakeCall {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  /** `false` when the read was a person's press (a Try again), absent for the page's own read. */
  readonly quiet?: false;
}

/** A client that answers `METHOD /path` from `handlers` and records each call. An unlisted route fails the test. */
export function fakeClient(handlers: Readonly<Record<string, Handler>>) {
  const calls: FakeCall[] = [];
  const client: RegistryClient = {
    request: async (path: string, _schema: unknown, init?: RequestInit & { quiet?: false }) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ method, path, body, ...(init?.quiet === false ? { quiet: false as const } : {}) });
      const handler = handlers[`${method} ${path}`];
      if (handler === undefined) throw new Error(`unexpected request ${method} ${path}`);
      return await handler(body);
    },
  } as RegistryClient;
  return { client, calls, factory: async () => client };
}
