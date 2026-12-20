import type { PublicWebLimits, PublicWebPort, PublicWebResponse } from '@ferretry/kernel/contract';

export interface Asked {
  readonly url: string;
  readonly limits: PublicWebLimits;
}

/** A public web whose answers are given by path: a string is the body, a number a status, a function anything else. */
export function fakeWeb(answers: Record<string, string | number | (() => PublicWebResponse | Promise<never>)>) {
  const asked: Asked[] = [];
  const web: PublicWebPort = {
    get: async (url, limits) => {
      asked.push({ url, limits });
      const answer = answers[url];
      if (answer === undefined) throw new Error('unreachable');
      if (typeof answer === 'function') return await answer();
      return {
        url,
        status: typeof answer === 'number' ? answer : 200,
        headers: { 'content-type': 'application/octet-stream' },
        body: new TextEncoder().encode(typeof answer === 'string' ? answer : ''),
      };
    },
  };
  return { web, asked };
}

export const LIST_URL = 'https://market.example.org/v0.1/servers';

export const serverLine = (name: string, version = '1.0.0', over: Record<string, unknown> = {}, meta?: unknown) => ({
  server: {
    name,
    description: `about ${name}`,
    version,
    packages: [
      {
        registryType: 'npm',
        identifier: `@example/${name.split('/')[1]}`,
        version,
        transport: { type: 'stdio' },
      },
    ],
    ...over,
  },
  ...(meta === undefined ? {} : { _meta: meta }),
});

export const page = (servers: unknown[], nextCursor?: string) =>
  JSON.stringify({ servers, metadata: { count: servers.length, ...(nextCursor === undefined ? {} : { nextCursor }) } });
