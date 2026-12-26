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
import { AT, login, loginList } from '../cli/fakes.ts';

const ADDRESS = 'ada@studio.example';
const withEmail = () =>
  login({
    id: 'claude-ada',
    label: 'work',
    email: ADDRESS,
    signOut: {
      available: true,
      sentence: `Sign out of ${ADDRESS} (work)? This also signs out claude in your terminal on box. No runtime uses it.`,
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

describe('the sign-out question, said without the address', () => {
  it('names the login by its tool and keeps what the question says will happen', () => {
    const view = withoutEmail(withEmail());
    expect(view.email).toBeUndefined();
    expect(view.signOut.sentence).toBe(
      'Sign out of Claude (work)? This also signs out claude in your terminal on box. No runtime uses it.',
    );
    expect(view.label).toBe('work');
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

describe('every answer a ferret may ask for', () => {
  it('holds the address nowhere, whichever route of Logins asks', async () => {
    const asked: string[] = [];
    for (const key of Object.keys(routes)) {
      asked.push(key);
      const answer = await ask(key, ferretStanding('ferret-one' as FerretId));
      expect(answer, key).not.toContain(ADDRESS);
      expect(answer, key).not.toContain('studio.example');
    }
    // a new route is a deliberate act: it joins this list or says why not
    expect(asked.sort()).toEqual([
      'GET /v1/logins',
      'GET /v1/logins/presets',
      'POST /v1/logins/:loginId/check',
      'POST /v1/logins/:loginId/test',
    ]);
  });
});
