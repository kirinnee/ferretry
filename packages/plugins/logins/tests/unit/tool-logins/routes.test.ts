/** The routes of the own accounts: who reads a name, and which changes ask a paired device for its passkey before anything is written. */
import { describe, expect, it } from 'bun:test';
import { FULL_DEVICE_GRANTS, LIMITED_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import { ferretStanding, governedDeviceStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { type FerretId, headersFrom, queryFrom, type RouteHandler } from '@ferretry/kernel/contract';
import { localArrival } from '@ferretry/kernel/host';
import { LoginIdSchema, type ToolLoginList } from '../../../contract/index.ts';
import { toolLoginRoutes } from '../../../daemon/lib/routes/tool-logins.ts';
import { ToolLoginRefusal } from '../../../daemon/lib/tool-logins/service.ts';
import manifest from '../../../manifest.ts';

const NAME = 'ada@studio.example';
const ID = LoginIdSchema.parse('kiro-other');
const LIST: ToolLoginList = {
  toolLogins: [{ id: ID, harness: 'kiro', tool: 'Kiro' as never, label: NAME as never, signedIn: 'yes' }],
  tools: [],
};

function world(refusal?: Error) {
  const done: string[] = [];
  const routes = toolLoginRoutes({
    list: async () => LIST,
    assertNew: async () => {
      if (refusal !== undefined) throw refusal;
    },
    add: async asked => {
      done.push('add');
      return { id: asked.id, change: 'added' };
    },
    edit: async () => {
      done.push('edit');
      return { id: ID, change: 'edited' };
    },
    assertFree: async () => {
      if (refusal !== undefined) throw refusal;
    },
    remove: async () => {
      done.push('remove');
      return { id: ID, change: 'removed' };
    },
  }) as unknown as Readonly<Record<string, RouteHandler>>;
  const ask = async (key: string, standing: object, body: unknown = {}, loginId = 'kiro-other') => {
    const answer = await routes[key]?.({
      request: {
        method: key.split(' ')[0],
        path: key.split(' ')[1],
        query: queryFrom([]),
        headers: headersFrom({ 'content-type': 'application/json' }),
        arrival: localArrival(true),
        text: async () => JSON.stringify(body),
      },
      params: new Map([['loginId', loginId]]),
      ...standing,
    } as never);
    return answer as { status: number; body: unknown };
  };
  return { ask, done };
}
const LIST_ROUTE = 'GET /v1/logins/tool';
const EDIT = 'PATCH /v1/logins/tool/:loginId';
const REMOVE = 'DELETE /v1/logins/tool/:loginId';
/** A phone that holds every grant; with `proof` it has just given its passkey. */
const phone = (proof: boolean) => ({
  ...governedDeviceStanding('phone', { grants: FULL_DEVICE_GRANTS }),
  claimFreshStepUp: () => proof,
});

describe('the name of an account', () => {
  it('is told to the owner and to a device that may set this computer up', async () => {
    const { ask } = world();
    for (const standing of [ownerStanding(), phone(true)])
      expect(String((await ask(LIST_ROUTE, standing)).body)).toContain(NAME);
  });
  it('is never told to a limited device or a ferret: they read the id and the state', async () => {
    const { ask } = world();
    for (const standing of [
      governedDeviceStanding('guest', { grants: LIMITED_DEVICE_GRANTS }),
      ferretStanding('ferret-one' as FerretId),
    ]) {
      const body = String((await ask(LIST_ROUTE, standing)).body);
      expect(body).not.toContain(NAME);
      expect(body).toContain('kiro-other');
    }
  });
});

describe('what asks for a passkey', () => {
  it('adding, a name, switching on again and removing: without one nothing is written', async () => {
    const { ask, done } = world();
    const slot = { id: 'x', harness: 'kiro' };
    expect((await ask('POST /v1/logins/tool', phone(false), slot)).status).toBe(403);
    expect((await ask(EDIT, phone(false), { label: 'Work' })).status).toBe(403);
    expect((await ask(EDIT, phone(false), { label: 'Work', disabled: true })).status).toBe(403);
    expect((await ask(EDIT, phone(false), { disabled: false })).status).toBe(403);
    expect((await ask(REMOVE, phone(false))).status).toBe(403);
    expect(done).toEqual([]);
    expect((await ask(EDIT, phone(true), { disabled: false })).status).toBe(200);
    expect((await ask(REMOVE, phone(true))).status).toBe(200);
    expect((await ask('POST /v1/logins/tool', phone(true), slot)).status).toBe(200);
    expect(done).toEqual(['edit', 'remove', 'add']);
  });
  it('a switch-off asks for none: it is the stricter side', async () => {
    const { ask, done } = world();
    expect((await ask(EDIT, phone(false), { disabled: true })).status).toBe(200);
    expect(done).toEqual(['edit']);
  });
});

describe('a refusal', () => {
  it('of an id that cannot be given out comes before the passkey, with a code the page goes on by', async () => {
    const used = world(new ToolLoginRefusal('tool_login_used', 'A ferret here was on an earlier account x'));
    await expect(used.ask('POST /v1/logins/tool', phone(false), { id: 'x', harness: 'kiro' })).rejects.toMatchObject({
      status: 409,
      code: 'tool_login_used',
    });
    expect(used.done).toEqual([]);
  });
  it('is the service’s own sentence: 409, and 404 for an account that is not here; a bad id is 400', async () => {
    const refused = world(new ToolLoginRefusal('tool_login_refused', 'There is a login x here already'));
    const add = 'POST /v1/logins/tool';
    await expect(refused.ask(add, ownerStanding(), { id: 'x', harness: 'kiro' })).rejects.toMatchObject({
      status: 409,
      message: 'There is a login x here already',
    });
    const gone = world(new ToolLoginRefusal('tool_login_unknown', 'There is no account x'));
    await expect(gone.ask(REMOVE, ownerStanding())).rejects.toMatchObject({ status: 404 });
    await expect(world().ask(REMOVE, ownerStanding(), {}, '../x')).rejects.toMatchObject({ status: 400 });
    expect((await world().ask(add, ownerStanding(), { id: 'x', harness: 'kiro', label: 'X' })).status).toBe(200);
    // Anything else that breaks is no refusal: it goes on as it is.
    const broken = new Error('the disk is full');
    await expect(world(broken).ask(REMOVE, ownerStanding())).rejects.toBe(broken);
  });
});

it('reading is for whoever may use the fleet; every change is a person’s with the right to set it up', () => {
  const declared = manifest.actions.routes.filter(route => route.path.startsWith('/v1/logins/tool'));
  expect(declared.map(route => [route.key as string, route.caller, route.capability?.axis])).toEqual([
    ['GET /v1/logins/tool', 'any', 'use'],
    ['POST /v1/logins/tool', 'person', 'configure'],
    ['PATCH /v1/logins/tool/:loginId', 'person', 'configure'],
    ['DELETE /v1/logins/tool/:loginId', 'person', 'configure'],
  ]);
});
