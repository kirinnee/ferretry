import { describe, expect, test } from 'bun:test';
import { headersFrom, queryFrom, type ApiRequest } from '@ferretry/kernel/contract';
import type { PluginClient, VerbInvocation } from '@ferretry/kernel/manifest';
import { buildToolVerbs } from '../../cli/lib/commands.ts';
import { renderSearch } from '../../cli/lib/render.ts';
import type { ToolSearchAnswer, ToolSearchQuery } from '../../contract/index.ts';
import { toolRoutes } from '../../daemon/routes.ts';

const FOUND: Extract<ToolSearchAnswer, { pin: string }> = {
  pin: 'a'.repeat(40),
  total: 3,
  from: 'fetched',
  results: [{ attr: 'jq', version: '1.7', license: 'MIT', description: 'JSON processor' }, { attr: 'jql' }],
};

const call = (query: [string, string][]) =>
  ({
    request: {
      method: 'GET',
      path: '/v1/tools/search',
      query: queryFrom(query),
      headers: headersFrom({}),
    } as unknown as ApiRequest,
  }) as never;

describe('GET /v1/tools/search', () => {
  const seen: ToolSearchQuery[] = [];
  const routes = toolRoutes(
    {} as never,
    {} as never,
    {} as never,
    {
      search: async query => {
        seen.push(query);
        return FOUND;
      },
    },
    async () => [],
    {} as never,
    {} as never,
  );
  const route = routes['GET /v1/tools/search'];

  test('the words, the limit and the system reach the search; the answer is the search’s', async () => {
    const response = await route(
      call([
        ['q', 'json'],
        ['limit', '5'],
        ['system', 'x86_64-linux'],
      ]),
    );
    expect(seen.at(-1)).toEqual({ q: 'json', limit: 5, system: 'x86_64-linux' });
    expect(response.status).toBe(200);
    await route(
      call([
        ['q', 'json'],
        ['limit', ''],
        ['system', ''],
      ]),
    );
    expect(seen.at(-1)).toEqual({ q: 'json' });
  });

  test.each([
    [[]],
    [[['q', ' ']]],
    [
      [
        ['q', 'x'],
        ['limit', '500'],
      ],
    ],
    [
      [
        ['q', 'x'],
        ['limit', 'many'],
      ],
    ],
    [
      [
        ['q', 'x'],
        ['system', 'bad system'],
      ],
    ],
  ])('a search that does not check is a 400: %j', async query => {
    await expect(route(call(query as [string, string][]))).rejects.toMatchObject({ status: 400 });
  });
});

function verbs(answer: unknown) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: unknown[] = [];
  const client = {
    call: async (route: string, init: unknown) => {
      calls.push([route, init]);
      return answer;
    },
  } as unknown as PluginClient;
  const handlers = buildToolVerbs(
    client,
    { out: t => void out.push(t), err: t => void err.push(t), isTty: false },
    {} as never,
    () => undefined,
  );
  const run = async (args: string[], options: VerbInvocation['options'] = {}) =>
    await handlers['tool search']({ args, options } as VerbInvocation);
  return { run, out, err, calls };
}

describe('fy tool search', () => {
  test('the words are joined, the query goes along, and the matches are printed', async () => {
    const { run, out, calls } = verbs(FOUND);
    expect(await run(['json', 'processor'], { limit: '5', system: 'aarch64-darwin' })).toBe(0);
    expect(calls[0]).toEqual([
      'GET /v1/tools/search',
      { query: { q: 'json processor', limit: '5', system: 'aarch64-darwin' } },
    ]);
    expect(out.join('')).toContain('3 matches, the best 2 shown (Nix list aaaaaaa, just read)');
    expect(out.join('')).toContain('jq  1.7  [MIT]');
    expect(out.join('')).toContain('JSON processor');
  });

  test('--json prints the answer as it is', async () => {
    const { run, out } = verbs(FOUND);
    expect(await run(['jq'], { json: true })).toBe(0);
    expect(JSON.parse(out.join(''))).toEqual(FOUND);
  });

  test('a search with no words or a bad limit is a usage error; an answer of "unavailable" is a failure with its sentence', async () => {
    expect(await verbs(FOUND).run([])).toBe(2);
    for (const limit of ['0', '51', 'x', '1.5']) expect(await verbs(FOUND).run(['jq'], { limit })).toBe(2);
    const down = verbs({ unavailable: 'could not reach the Nix channel' });
    expect(await down.run(['jq'])).toBe(1);
    expect(down.err.join('')).toContain('could not reach the Nix channel');
  });
});

describe('renderSearch', () => {
  test('none, one and a list from this machine', () => {
    expect(renderSearch({ ...FOUND, total: 0, results: [] })).toContain('Nothing in the Nix package list matches that');
    expect(renderSearch({ ...FOUND, total: 1, results: [{ attr: 'jq' }], from: 'stored' })).toBe(
      '1 match (Nix list aaaaaaa, kept on this machine)\n  jq\n',
    );
  });
});
