import { describe, expect, test } from 'bun:test';
import { ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import {
  type ApiRequest,
  type CallContext,
  type CallStanding,
  NoEffectError,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { MemoryStateFolder, owner, testArrival } from '@ferretry/kernel/testing';
import { AsksRulesFile } from '../../../contract/rules.ts';
import { ownerOnly, ruleRoutes } from '../../../daemon/lib/routes/rule-routes.ts';
import { RuleRefusal, RulesService } from '../../../daemon/lib/rules/service.ts';

const ME = 'f-me';
const OTHER = 'f-other';
const GET = 'GET /v1/ferrets/:ferretId/agenda-rules';
const POST = 'POST /v1/ferrets/:ferretId/agenda-rules';

/** The two handlers over a real service on an in-memory state port; a call is made as a stated caller. */
const world = () => {
  const service = new RulesService({
    state: new MemoryStateFolder().port([AsksRulesFile]),
    now: () => '2026-12-24T20:00:00.000Z',
  });
  const handlers = ruleRoutes(service) as unknown as Record<string, RouteHandler>;
  const call = async (
    route: string,
    standing: CallStanding,
    options: { ferret?: string; body?: unknown; all?: boolean } = {},
  ) => {
    const request: ApiRequest = {
      method: route.split(' ')[0] as string,
      path: `/v1/ferrets/${options.ferret ?? ME}/agenda-rules`,
      query: new Map(options.all === true ? [['all', ['1']]] : []),
      headers: new Map([['x-fy-request-id', crypto.randomUUID()]]),
      arrival: testArrival(owner()),
      text: async () => (options.body === undefined ? '' : JSON.stringify(options.body)),
    };
    const params = new Map([['ferretId', options.ferret ?? ME]]);
    return await (handlers[route] as RouteHandler)({ request, params, ...standing } as unknown as CallContext);
  };
  /** The status the call ended with: a 200 answer, or the refusal's. */
  const status = async (...args: Parameters<typeof call>): Promise<number> =>
    await call(...args).then(
      response => response.status,
      (error: unknown) => (error instanceof NoEffectError ? error.status : Number.NaN),
    );
  return { call, status };
};

describe('the rules routes: who may read and change which ferret’s rules', () => {
  test('a ferret reads and changes its own rules; the body is the rules', async () => {
    const { call } = world();
    const mine = ferretStanding(ME as never);
    const added = await call(POST, mine, { body: { action: 'add', words: 'keep the logs short' } });
    expect(added.status).toBe(200);
    expect(JSON.parse(added.body).rule.id).toBe('R1');
    const read = JSON.parse((await call(GET, mine)).body) as { waiting: unknown[]; ended?: unknown[] };
    expect(read.waiting).toHaveLength(1);
    expect(read.ended).toBeUndefined();
    await call(POST, mine, { body: { action: 'drop', id: 'R1' } });
    const all = JSON.parse((await call(GET, mine, { all: true })).body) as { ended?: unknown[] };
    expect(all.ended).toHaveLength(1);
  });

  test('another ferret is refused (403) on read and on change', async () => {
    const { status } = world();
    const other = ferretStanding(OTHER as never);
    expect(await status(GET, other)).toBe(403);
    expect(await status(POST, other, { body: { action: 'add', words: 'not yours to keep' } })).toBe(403);
  });

  test('the owner reads any ferret’s rules, approves and removes one, and adds nothing from here (403); a ferret approves none', async () => {
    const { call, status } = world();
    await call(POST, ferretStanding(ME as never), { body: { action: 'add', words: 'keep the logs short' } });
    const owners = ownerStanding('cli');
    expect(JSON.parse((await call(GET, owners)).body).waiting).toHaveLength(1);
    const yes = { action: 'approve', ids: ['R1'] };
    expect(await status(POST, ferretStanding(ME as never), { body: yes })).toBe(403);
    expect(JSON.parse((await call(POST, owners, { body: yes })).body).inForce).toHaveLength(1);
    expect(await status(POST, owners, { body: { action: 'add', words: 'not from here' } })).toBe(403);
    expect(JSON.parse((await call(POST, owners, { body: { action: 'drop', id: 'R1' } })).body).inForce).toEqual([]);
  });

  test('a refusal of the service keeps its status (an unknown id is a 404), and a path with no ferret id is a 400', async () => {
    const { status } = world();
    expect(await status(POST, ferretStanding(ME as never), { body: { action: 'drop', id: 'R7' } })).toBe(404);
    expect(await status(GET, ferretStanding(ME as never), { ferret: '' })).toBe(400);
  });

  test('an error that is not a refusal is not turned into one', async () => {
    const broken = ruleRoutes({
      read: async () => {
        throw new Error('the disk is gone');
      },
    } as never) as unknown as Record<string, RouteHandler>;
    const request = {
      method: 'GET',
      path: '',
      query: new Map(),
      headers: new Map(),
      arrival: testArrival(owner()),
      text: async () => '',
    };
    await expect(
      (broken[GET] as RouteHandler)({
        request,
        params: new Map([['ferretId', ME]]),
        ...ferretStanding(ME as never),
      } as never),
    ).rejects.toThrow('the disk is gone');
  });
});

describe('a call that carries no human or session provenance', () => {
  test('is refused (403) before any rule is read', async () => {
    const { status } = world();
    expect(await status(GET, { ...ownerStanding('cli'), actor: undefined } as never)).toBe(403);
  });
});

describe('the owner door shuts by itself', () => {
  test('an id that is neither the host nor a device is refused (403), however it got there; the host and a device pass', () => {
    expect(() => ownerOnly('someone-else')).toThrow('rules are read and changed by the ferret and the owner only');
    expect(() => ownerOnly('')).toThrow(RuleRefusal);
    expect(() => ownerOnly('host')).not.toThrow();
    expect(() => ownerOnly('device:d-1')).not.toThrow();
  });
});
