import { describe, expect, test } from 'bun:test';
import { CONFIGURE, USE } from '../../contract/policy.ts';
import manifest from '../../manifest.ts';

const routes = manifest.actions.routes;
const members = manifest.actions.memberRoutes;

describe('registries manifest', () => {
  test('declares registry and public review routes, three GitHub reads, two Find reads, five marketplace site routes, four pulled-item routes, six download link routes, eleven member routes, and three guest routes', () => {
    expect(routes).toHaveLength(79);
    expect(routes.filter(entry => entry.key.includes('/v1/registry-pulls')).map(entry => entry.key)).toEqual([
      'GET /v1/registry-pulls',
      'POST /v1/registry-pulls/withdrawn',
      'POST /v1/registry-pulls/blocked',
      'DELETE /v1/registry-pulls/blocked/:publisher',
    ]);
    expect(routes.filter(entry => entry.key.startsWith('POST /v1/registry/github/')).map(entry => entry.key)).toEqual([
      'POST /v1/registry/github/resolve',
      'POST /v1/registry/github/list',
      'POST /v1/registry/github/read',
    ]);
    expect(members).toHaveLength(14);
  });
  test('making a registry public is sharing.configure and the kernel records who did it; copying its link is sharing.use', () => {
    const visibility = routes.find(entry => entry.key === 'PUT /v1/registries/:id/visibility');
    expect(visibility?.capability).toEqual(CONFIGURE.sharing);
    expect(visibility?.caller).toBe('person');
    expect('record' in (visibility?.audit ?? {})).toBe(true);
    const link = routes.find(entry => entry.key === 'GET /v1/registries/:id/public-link');
    expect(link?.capability).toEqual(USE.sharing);
  });
  test("Projects' and Skills' routes, mounted from registries.ts today, are not declared here", () => {
    expect(routes.some(entry => /\/v1\/(projects|skills)\b/u.test(entry.key))).toBe(false);
    expect(routes.some(entry => /\/v1\/sessions\/:sessionId\/skills/u.test(entry.key))).toBe(false);
    expect(routes.some(entry => entry.key.includes('/v1/skill-installs'))).toBe(false);
  });
  test('joining and unlocking need only a member key; everything else a member reads needs the unlock', () => {
    const keyOnly = members.filter(entry => entry.member === 'key').map(entry => entry.key);
    expect(keyOnly.sort()).toEqual([
      'POST /v1/shared/passkeys',
      'POST /v1/shared/passkeys/options',
      'POST /v1/shared/unlock',
      'POST /v1/shared/unlock/options',
    ]);
    for (const entry of members) expect(entry.noStore).toBe(true);
  });
  // A member unlocks with its own passkeys and never steps up: Gate's `step-up` hook has Access as its only taker.
  test('needs Access by token name and takes the member credential and session mode (never a step-up)', () => {
    expect(Object.keys(manifest.needs ?? {})).toEqual(['access', 'gate', 'vault', 'sealed']);
    expect(Object.keys(manifest.uses)).toEqual(['connections', 'ferrets', 'projects', 'skills', 'runtimes', 'mcp']);
    expect(manifest.hooks.takes.map(take => `${take.hook.name}:${take.key}`)).toEqual([
      'credentials:member',
      'session.modes:member',
      'session.modes:guest',
    ]);
  });
});
