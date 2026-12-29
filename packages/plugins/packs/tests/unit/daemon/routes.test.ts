import { describe, expect, test } from 'bun:test';
import { BodyTooLargeError, type Log, MAX_TEXT_BODY_BYTES, type Redaction } from '@ferretry/kernel/contract';
import { packRoutes, type PackSubsystem } from '../../../daemon/lib/routes.ts';

const silentLog: Log = { debug() {}, info() {}, warn() {}, error() {}, child: () => silentLog };

/** Every body-taking route records what reached the subsystem, so a refusal can prove nothing did. */
function stand() {
  const reached: string[] = [];
  const subsystem = {
    service: {
      recommend: async () => {
        reached.push('recommend');
        throw new Error('stand-in');
      },
    },
    routing: {
      cleanUp: {
        start: async () => {
          reached.push('clean-up');
          return { outcome: 'refused', message: 'no runtime is ready' };
        },
      },
      file: {
        accept: async () => {
          reached.push('accept');
          throw new Error('stand-in');
        },
      },
    },
    events: async (ferret: string, caller: string | undefined, limit: number) => {
      reached.push(`events ${ferret} ${String(caller)} ${String(limit)}`);
      return ferret === 'f1'
        ? { root: { id: 'f1', name: 'f1' }, at: '2026-12-20T12:00:00.000Z', total: 0, events: [] }
        : undefined;
    },
    messages: async (
      ferret: string,
      caller: string | undefined,
      options: { limit: number; includeFerretry: boolean },
    ) => {
      reached.push(`messages ${ferret} ${String(caller)} ${options.limit} ${String(options.includeFerretry)}`);
      return ferret === 'f1'
        ? {
            root: { id: 'f1', name: 'f1' },
            at: '2026-12-20T12:00:00.000Z',
            members: [],
            total: 0,
            messages: [],
            ferretryTotal: 0,
            fromOutsideTotal: 0,
            unreadable: 0,
            notRead: 0,
          }
        : undefined;
    },
    readSwitch: async (ferret: string) => (ferret === 'f1' ? { enabled: false } : undefined),
    setSwitch: async (ferret: string, enabled: boolean) => {
      reached.push(`switch ${ferret} ${String(enabled)}`);
      return undefined;
    },
  } as unknown as PackSubsystem;
  return { reached, routes: packRoutes(subsystem, {} as Redaction, silentLog) };
}

/** A call carrying exactly `text`, read the way every arrival reads one: over the route's bound is a 413. */
const rawCall = (text: string) =>
  ({
    request: {
      text: async (limit?: number) => {
        if (limit !== undefined && new TextEncoder().encode(text).byteLength > limit)
          throw new BodyTooLargeError(limit);
        return text;
      },
    },
    params: new Map([['ferretId', 'f1']]),
  }) as never;

const refused = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  return error as { status: number; code?: string; message?: string };
};

type Name =
  | 'POST /v1/pack/routing/clean-up'
  | 'POST /v1/pack/routing/accept'
  | 'POST /v1/pack/recommend'
  | 'PATCH /v1/ferrets/:ferretId/pack';

/** Each route, a body its schema refuses (carrying a value that must never come back out), and a body it takes. */
const ROUTES: readonly [Name, unknown][] = [
  ['POST /v1/pack/routing/clean-up', { mode: 'SECRET-VALUE' }],
  ['POST /v1/pack/routing/accept', { prompt: 'SECRET-VALUE' }],
  ['POST /v1/pack/recommend', { task: 42, extra: 'SECRET-VALUE' }],
  ['PATCH /v1/ferrets/:ferretId/pack', { enabled: 'SECRET-VALUE' }],
];

/** Packs reads its bodies the way today's `pack` mount does: through the shared bounded parser, refused with its codes. */
describe.each(ROUTES)('%s reads its body as today', (name, wrong) => {
  test('a body over the 512 KiB text bound is 413 body_too_large, read with that bound', async () => {
    const { reached, routes } = stand();
    const limits: (number | undefined)[] = [];
    const oversize = {
      request: {
        text: async (limit?: number) => {
          limits.push(limit);
          throw new BodyTooLargeError(limit ?? 0);
        },
      },
      params: new Map([['ferretId', 'f1']]),
    } as never;

    const error = await refused(routes[name](oversize));

    expect(error).toMatchObject({ status: 413, code: 'body_too_large' });
    expect(limits).toEqual([MAX_TEXT_BODY_BYTES]);
    expect(reached).toEqual([]);
  });

  test('an empty body is 400 invalid_json, not an empty object', async () => {
    const { reached, routes } = stand();

    expect(await refused(routes[name](rawCall('')))).toMatchObject({ status: 400, code: 'invalid_json' });
    expect(reached).toEqual([]);
  });

  test('a body that is not JSON is 400 invalid_json', async () => {
    const { reached, routes } = stand();

    expect(await refused(routes[name](rawCall('{nope')))).toMatchObject({ status: 400, code: 'invalid_json' });
    expect(reached).toEqual([]);
  });

  test('a body that is not the schema is 400 invalid_request and never echoes its values', async () => {
    const { reached, routes } = stand();

    const error = await refused(routes[name](rawCall(JSON.stringify(wrong))));

    expect(error).toMatchObject({ status: 400, code: 'invalid_request' });
    expect(error.message ?? '').not.toContain('SECRET-VALUE');
    expect(reached).toEqual([]);
  });
});

describe('a valid Packs body is read as before', () => {
  test('a clean-up request reaches the subsystem and its refusal is served as 200', async () => {
    const { reached, routes } = stand();

    const response = (await routes['POST /v1/pack/routing/clean-up'](rawCall('{}'))) as { status: number };

    expect(response.status).toBe(200);
    expect(reached).toEqual(['clean-up']);
  });

  test('a switch request reaches the subsystem with its parsed value', async () => {
    const { reached, routes } = stand();

    const error = await refused(routes['PATCH /v1/ferrets/:ferretId/pack'](rawCall('{"enabled":true}')));

    expect(error).toMatchObject({ status: 404, code: 'not-found' });
    expect(reached).toEqual(['switch f1 true']);
  });
});

describe('the routes that answer from the subsystem', () => {
  const routing = { text: 'Use the cheapest model that can do it.', source: 'default' as const };
  const subsystem = {
    service: {
      inventory: async () => ({ at: '2026-11-07T10:00:00.000Z', runtimes: [], models: [], routing }),
      recommend: async () => ({ routing, available: [] }),
    },
    routing: {
      file: { undo: async () => ({ outcome: 'nothing', message: 'There was no earlier prompt to go back to.' }) },
    },
    result: async () => undefined,
  } as unknown as PackSubsystem;
  const routes = packRoutes(subsystem, {} as Redaction, silentLog);
  const person = { request: { text: async () => '{}' }, params: new Map() } as never;
  const ferret = {
    request: { text: async () => '{}' },
    params: new Map(),
    credential: { tokenClass: 'ferret', ferret: 'f9' },
  } as never;
  const bodyOf = async (promise: Promise<unknown>) => JSON.parse(((await promise) as { body: string }).body);

  test('GET /v1/pack/inventory answers the inventory the service read', async () => {
    expect(await bodyOf(routes['GET /v1/pack/inventory']({} as never))).toMatchObject({
      runtimes: [],
      models: [],
      routing,
    });
  });

  test('POST /v1/pack/recommend answers the recommendation for a request body it takes', async () => {
    const call = { request: { text: async () => '{"task":"fix it"}' }, params: new Map() } as never;
    expect(await bodyOf(routes['POST /v1/pack/recommend'](call))).toEqual({ routing, available: [] });
  });

  test('POST /v1/pack/routing/undo answers what the undo did for a person', async () => {
    expect(await bodyOf(routes['POST /v1/pack/routing/undo'](person))).toEqual({
      outcome: 'nothing',
      message: 'There was no earlier prompt to go back to.',
    });
  });

  test('POST /v1/pack/routing/undo is refused to a ferret’s own credential', async () => {
    expect(await refused(routes['POST /v1/pack/routing/undo'](ferret))).toMatchObject({
      status: 403,
      code: 'forbidden',
    });
  });

  test('a ferret id in the path that is empty or cannot be decoded is 400 invalid_ferret_id', async () => {
    for (const id of ['', '%E0%A4%A'])
      expect(
        await refused(routes['GET /v1/ferrets/:ferretId/pack']({ params: new Map([['ferretId', id]]) } as never)),
      ).toMatchObject({ status: 400, code: 'invalid_ferret_id' });
  });
});

describe('how one ferret’s own switch stands', () => {
  const name = 'GET /v1/ferrets/:ferretId/pack/switch';
  const call = (ferret: string) => ({ request: {}, params: new Map([['ferretId', ferret]]) }) as never;

  test('answers on or off, and 404 for a ferret that is not there', async () => {
    const { routes } = stand();
    const { body } = (await routes[name](call('f1'))) as { body: string };
    expect(JSON.parse(body)).toEqual({ enabled: false });
    expect(await refused(routes[name](call('nobody')))).toMatchObject({ status: 404, code: 'not-found' });
  });
});

describe('the pack events route', () => {
  const call = (ferret: string, limit?: string) =>
    ({
      request: { query: new Map(limit === undefined ? [] : [['limit', [limit]]]) },
      params: new Map([['ferretId', ferret]]),
    }) as never;

  test('answers the log for a ferret, reading limit from the query and clamping it', async () => {
    const { reached, routes } = stand();

    const response = (await routes['GET /v1/ferrets/:ferretId/pack/events'](call('f1', '7'))) as { status: number };
    await routes['GET /v1/ferrets/:ferretId/pack/events'](call('f1'));
    await routes['GET /v1/ferrets/:ferretId/pack/events'](call('f1', '9999'));

    expect(response.status).toBe(200);
    expect(reached).toEqual(['events f1 undefined 7', 'events f1 undefined 50', 'events f1 undefined 200']);
  });

  test('is 404 for a ferret that is not there', async () => {
    const { routes } = stand();

    expect(await refused(routes['GET /v1/ferrets/:ferretId/pack/events'](call('nobody')))).toMatchObject({
      status: 404,
      code: 'not-found',
    });
  });
});

describe('the pack messages route', () => {
  const call = (ferret: string, query: readonly (readonly [string, string[]])[] = []) =>
    ({ request: { query: new Map(query) }, params: new Map([['ferretId', ferret]]) }) as never;
  const path = 'GET /v1/ferrets/:ferretId/pack/messages';

  test('reads limit and the Ferretry switch from the query, clamping the limit', async () => {
    const { reached, routes } = stand();
    const response = (await routes[path](
      call('f1', [
        ['limit', ['9']],
        ['ferretry', ['1']],
      ]),
    )) as { status: number };
    await routes[path](call('f1'));
    await routes[path](call('f1', [['limit', ['9999']]]));
    expect(response.status).toBe(200);
    expect(reached).toEqual([
      'messages f1 undefined 9 true',
      'messages f1 undefined 200 false',
      'messages f1 undefined 500 false',
    ]);
  });

  test('is 404 for a ferret that is not there', async () => {
    const { routes } = stand();
    expect(await refused(routes[path](call('nobody')))).toMatchObject({ status: 404, code: 'not-found' });
  });
});

describe('Packs route exceptions', () => {
  test('a routing job with an unusable id is still a 404, without looking it up', async () => {
    const { routes } = stand();
    for (const jobId of ['', '%', '..%2Fsecret']) {
      const error = await refused(
        routes['GET /v1/pack/routing/jobs/:jobId']({ params: new Map([['jobId', jobId]]) } as never),
      );
      expect(error).toMatchObject({ status: 404, code: 'not-found', message: 'no such routing prompt clean-up' });
    }
  });

  test('an unexpected failure logs its route and cause, while the refusal keeps the cause private', async () => {
    const entries: unknown[] = [];
    const log: Log = { ...silentLog, error: (...args) => void entries.push(args) };
    const routes = packRoutes(
      {
        service: {
          inventory: async () => {
            throw new Error('private provider detail');
          },
        },
      } as unknown as PackSubsystem,
      {} as Redaction,
      log,
    );
    const error = await refused(routes['GET /v1/pack/inventory']({} as never));
    expect(error).toMatchObject({ status: 503, code: 'pack_unavailable' });
    expect(error.message).not.toContain('private provider detail');
    expect(entries).toEqual([
      ['GET /v1/pack/inventory failed: private provider detail', { route: 'GET /v1/pack/inventory' }],
    ]);
  });
});
