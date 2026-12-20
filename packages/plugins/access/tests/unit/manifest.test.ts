import { describe, expect, test } from 'bun:test';
import { AUDIT } from '../../contract/index.ts';
import manifest from '../../manifest.ts';

const routes = manifest.actions.routes;
const byKey = new Map(routes.map(route => [route.key, route]));

describe('access manifest', () => {
  test('draws the /pair screen alone (no drawer, bars or side column), like the first run it is reached from', () => {
    expect(manifest.ui?.screens?.find(screen => screen.id === 'pair')).toMatchObject({
      path: '/pair',
      daemonless: true,
      chrome: 'none',
    });
  });

  test("declares today's pairing, passkey, unlock and push routes, and not the daemon-wide grants", () => {
    expect(routes).toHaveLength(23);
    // DECISIONS-1 #4: the seen route is Agenda's; Access keeps push subscriptions.
    expect(routes.map(route => route.key as string)).not.toContain('POST /v1/push/seen');
    expect(byKey.has('POST /v1/push/subscriptions')).toBe(true);
    expect(byKey.has('POST /v1/pair/code')).toBe(true);
    expect(byKey.has('POST /v1/unlock')).toBe(true);
    expect([...byKey.keys()].some(key => key.includes('/v1/grants'))).toBe(false);
  });
  test('minting an invite is a person route on pairing.use, kept in the audit log, never stored', () => {
    const mint = byKey.get('POST /v1/pair/code');
    expect(mint?.caller).toBe('person');
    expect(mint?.capability?.axis).toBe('use');
    expect(mint?.noStore).toBe(true);
    expect(mint?.audit).toEqual({ record: AUDIT.pairingCodeMinted });
  });
  test('the --open redirect page is made by the daemon for the host admin credential alone, never stored', () => {
    const redirect = byKey.get('POST /v1/pair/redirect');
    expect(redirect?.minimum).toBe('admin-token');
    expect(redirect?.noStore).toBe(true);
    expect(redirect?.capability).toBeUndefined();
    // Pinned to the host: a relayed arrival carrying the admin bearer is refused by the gate (R262).
    expect(redirect?.privilegedOnly).toBe(true);
  });
  test("a worker's key rotation is a worker-only route: no capability, no unlock, never stored, no body of its own in the log", () => {
    const rotate = byKey.get('POST /v1/workers/key');
    expect(rotate?.principal).toBe('worker');
    expect(rotate?.minimum).toBe('authenticated');
    expect(rotate?.caller).toBe('person');
    expect(rotate?.noStore).toBe(true);
    expect(rotate?.capability).toBeUndefined();
    expect(rotate?.unlockExempt).toBeUndefined();
    // Every OTHER Access route is for a browser or the owner: none but this one may name the worker principal.
    expect(routes.filter(route => route.principal === 'worker').map(route => route.key)).toEqual([
      'POST /v1/workers/key',
    ]);
  });
  test('revoking a device only narrows, so it is never harder than granting', () => {
    expect(byKey.get('DELETE /v1/pair/devices/:deviceId')?.capability?.narrowing).toBe(true);
  });
  test('only the ceremonies a locked device needs are unlock-exempt', () => {
    expect(
      routes
        .filter(route => route.unlockExempt)
        .map(route => route.key)
        .sort(),
    ).toEqual([
      'GET /v1/passkeys',
      'POST /v1/passkeys',
      'POST /v1/passkeys/failure',
      'POST /v1/passkeys/options',
      'POST /v1/unlock',
      'POST /v1/unlock/options',
    ]);
  });
  test('takes the device credential, step-up and both session modes', () => {
    expect(manifest.hooks.takes.map(take => `${take.hook.name}:${take.key}`)).toEqual([
      'credentials:device',
      'step-up:device',
      'session.modes:device',
      'session.modes:pair',
    ]);
  });
  test('every half is implemented, and the app half provides the device claims to the shell', async () => {
    for (const half of ['daemon', 'app', 'cli']) {
      const module = await import(`../../${half}/index.ts`);
      expect(module.default.skeleton).not.toBe(true);
    }
    const app = (await import('../../app/index.ts')).default;
    expect(typeof app.shell.claims).toBe('function');
  });
});
