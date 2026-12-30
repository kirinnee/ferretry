/**
 * WHO IS TOLD A LOGIN'S EMAIL (owner decision 2026-12-26, dominik's rule): the real grant rule (`governedDeviceStanding` runs Gate's own
 * `decideCapability`) into the REAL route, one row for every kind of caller. Every address here is invented.
 */
import { describe, expect, it } from 'bun:test';
import { FULL_DEVICE_GRANTS, LIMITED_DEVICE_GRANTS, NO_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import {
  ferretStanding,
  governedDeviceStanding,
  ownerStanding,
  wardenStanding,
} from '@ferretry/core-gate/contract/testing';
import { headersFrom, queryFrom, type FerretId, type RouteHandler } from '@ferretry/kernel/contract';
import { localArrival } from '@ferretry/kernel/host';
import { LoginListSchema, LoginViewSchema } from '../../../contract/index.ts';
import { mayReadEmail, withoutEmail } from '../../../contract/email-door.ts';
import { type LoginsSubsystem, loginRoutes } from '../../../daemon/lib/routes/logins.ts';
import manifest from '../../../manifest.ts';
import { AT, login, loginList } from '../cli/fakes.ts';

const ADDRESS = 'ada@studio.example';
const withEmail = () =>
  login({
    id: 'claude-ada',
    label: 'work',
    email: ADDRESS,
    signOut: {
      available: true,
      sentence: 'Sign out of work? This also signs out claude in your terminal on box. No runtime uses it.',
      runtimesAffected: 0,
      signsOutTerminal: true,
    },
  });

const subsystem = (): LoginsSubsystem => ({
  list: async () => loginList(withEmail()),
  check: async () => withEmail(),
  test: async id => ({ loginId: id, ok: true, code: 'ok', message: 'Works.', spent: 'nothing', at: AT }) as never,
  presets: async () => ({ presets: [] }),
});
const routes = loginRoutes(subsystem()) as Readonly<Record<string, RouteHandler>>;

const carried = { kind: 'carried', carrier: 'relay' } as never;
const delegated = { kind: 'delegated', by: 'connector', grant: 'g1' } as never;

/** The handler asked the way the dispatcher does, as the standing says; `arrival` replaces the local one. */
async function ask(key: string, standing: object, arrival?: never): Promise<string> {
  const request = {
    method: key.split(' ')[0],
    path: key.split(' ')[1],
    query: queryFrom([]),
    headers: headersFrom({ 'content-type': 'application/json' }),
    arrival: arrival ?? localArrival(true),
    text: async () => '{}',
  };
  const params = new Map([['loginId', 'claude-ada']]);
  const response = await routes[key]?.({ request, params, ...standing } as never);
  return String((response as { body: unknown }).body);
}

const WHO: readonly (readonly [string, () => object, never | undefined, boolean])[] = [
  ['a full device', () => governedDeviceStanding('phone', { grants: FULL_DEVICE_GRANTS }), undefined, true],
  [
    'the same device when it is not unlocked (a name asks for no passkey, as the list asks none today)',
    () => governedDeviceStanding('phone', { grants: FULL_DEVICE_GRANTS, stepUp: false, stepUpOnActions: true }),
    undefined,
    true,
  ],
  [
    'a device that may use the fleet but not configure it',
    () =>
      governedDeviceStanding('tablet', { grants: { ...FULL_DEVICE_GRANTS, fleet: { use: true, configure: false } } }),
    undefined,
    false,
  ],
  ['a limited device', () => governedDeviceStanding('guest', { grants: LIMITED_DEVICE_GRANTS }), undefined, false],
  [
    'a device with no grant at all',
    () => governedDeviceStanding('worker', { grants: NO_DEVICE_GRANTS }),
    undefined,
    false,
  ],
  ['a ferret', () => ferretStanding('ferret-one' as FerretId), undefined, false],
  ['the Warden', () => wardenStanding('warden-one' as FerretId), undefined, false],
  [
    'a connector',
    () => ({
      actor: 'connector:g1',
      credential: { kind: 'authenticated', tokenClass: 'connector', grant: 'g1' },
      presentation: {
        local: false,
        adminToken: false,
        actor: 'connector:g1',
        stepUp: false,
        connector: { route: 'x' },
      },
    }),
    delegated,
    false,
  ],
  ['the admin token at the computer', () => ownerStanding('cli'), undefined, true],
  ['the admin token by relay', () => ownerStanding('cli'), carried, false],
  [
    'the admin token with a ferret named behind it',
    () => ({ ...ownerStanding('cli'), actor: 'ferret:ferret-one' }),
    undefined,
    false,
  ],
  ['a call that carries no credential at all', () => ({}), undefined, false],
];

describe('GET /v1/logins: who is told the email', () => {
  for (const [who, standing, arrival, told] of WHO) {
    it(`${told ? 'tells' : 'does not tell'} ${who}`, async () => {
      const text = await ask('GET /v1/logins', standing(), arrival);
      const list = LoginListSchema.parse(JSON.parse(text));
      if (told) expect(list.logins[0]?.email).toBe(ADDRESS);
      else {
        expect(list.logins[0]?.email).toBeUndefined();
        // not in the sentence either, nor anywhere in the answer
        expect(text).not.toContain(ADDRESS);
        expect(text).not.toContain('studio.example');
      }
      // the rest of the answer is the same for everyone
      expect(list.logins[0]).toMatchObject({ id: 'claude-ada', label: 'work', harness: 'claude-code' });
    });
  }
});

describe('POST /v1/logins/:loginId/check: the answer says nothing the list would not', () => {
  for (const [who, standing, arrival, told] of WHO) {
    it(`${told ? 'tells' : 'does not tell'} ${who}`, async () => {
      const text = await ask('POST /v1/logins/:loginId/check', standing(), arrival);
      const view = LoginViewSchema.parse(JSON.parse(text));
      if (told) expect(view.email).toBe(ADDRESS);
      else expect(text).not.toContain(ADDRESS);
    });
  }
});

describe('the field taken off', () => {
  it('drops the email and keeps everything else, a label a person typed included', () => {
    const view = withoutEmail(withEmail());
    expect(view.email).toBeUndefined();
    expect(view.label).toBe('work');
    expect(view.signOut.sentence).toBe(
      'Sign out of work? This also signs out claude in your terminal on box. No runtime uses it.',
    );
  });

  it('drops a label that IS the address (an older copy made one of it), in any case and with spaces round it', () => {
    expect(withoutEmail(login({ id: 'a', email: ADDRESS, label: ` ${ADDRESS.toUpperCase()} ` })).label).toBeUndefined();
    expect(withoutEmail(login({ id: 'a', email: ADDRESS, label: 'ada at the studio' })).label).toBe(
      'ada at the studio',
    );
  });

  it('leaves a login that has no email as it was', () => {
    const plain = login({ id: 'claude-b', email: undefined });
    expect(withoutEmail(plain)).toBe(plain);
  });

  it('is closed by default: nothing, or a call it cannot name, is no', () => {
    expect(mayReadEmail(undefined)).toBe(false);
    expect(mayReadEmail({ request: { arrival: localArrival(true) } as never })).toBe(false);
  });
});

/** Every route Logins lets a ferret call, from its manifest, and how each is held to the rule. A new one has to join here by name. */
const FERRET_ROUTES: Readonly<Record<string, string>> = {
  'GET /v1/logins': 'asked below as a ferret: the list',
  'POST /v1/logins/:loginId/check': 'asked below as a ferret: a LoginView',
  'POST /v1/logins/:loginId/test': 'asked below as a ferret: a fixed sentence',
  'GET /v1/logins/tool': 'the name of an own account is held by the same door, rows in tool-logins/routes.test.ts',
  'GET /v1/logins/presets': 'asked below as a ferret: provider presets, no login',
  'POST /v1/logins/changes':
    'a staged change: its consequences are made without the address (credentials-service whoOf), row in credentials tests',
  'GET /v1/models': 'model names only',
  'POST /v1/logins/:loginId/model-list/refresh': 'model names only',
  'POST /v1/logins/:loginId/model-list/force': 'model names only',
  'GET /v1/logins/burn': 'instants, weighed percentages and login names only',
  'POST /v1/models/refresh': 'model names only',
  'POST /v1/models/local/refresh': 'model names only',
};

describe('every answer a ferret may ask for', () => {
  it('names every route of Logins a ferret may call, so a new one joins by itself', () => {
    const open: readonly string[] = manifest.actions.routes
      .filter(route => route.caller === 'any')
      .map(route => route.key);
    expect(open.toSorted()).toEqual(Object.keys(FERRET_ROUTES).toSorted());
  });

  it('holds the address nowhere, whichever of the asked routes it asks', async () => {
    const asked = Object.entries(FERRET_ROUTES)
      .filter(([, how]) => how.startsWith('asked below'))
      .map(([key]) => key);
    for (const key of asked) {
      const answer = await ask(key, ferretStanding('ferret-one' as FerretId));
      expect(answer, key).not.toContain(ADDRESS);
      expect(answer, key).not.toContain('studio.example');
    }
    expect(asked.toSorted()).toEqual(Object.keys(routes).toSorted());
  });
});

describe('a label that is the address', () => {
  it('counts as no label wherever a sentence is made, and a typed one stays', async () => {
    const { labelBesidesEmail } = await import('../../../contract/email-door.ts');
    expect(labelBesidesEmail(' Ada@Studio.Example ', ADDRESS)).toBeUndefined();
    expect(labelBesidesEmail('studio', ADDRESS)).toBe('studio');
    expect(labelBesidesEmail(ADDRESS, undefined)).toBe(ADDRESS);
    expect(labelBesidesEmail(undefined, ADDRESS)).toBeUndefined();
  });
});
