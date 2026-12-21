import { expect, test } from 'bun:test';
import type { HolderId, PluginId, SessionId } from '../../../contract/ids.ts';
import type { SessionPrincipal } from '../../../contract/session.ts';
import { instantFromEpochMs } from '@ferretry/std';
import { jsonResponse } from '../../../contract/http.ts';
import { Dispatcher, type MountedMemberRoute } from '../../../host/dispatch.ts';
import { recordingAdmission, request } from './fixtures.ts';

const owner = { plugin: 'registry' as PluginId, title: 'Registry', serving: () => ({ kind: 'serving' as const }) };
const principal = (kind: SessionPrincipal['kind']): SessionPrincipal => ({
  kind,
  holder: 'one' as HolderId,
  session: 's' as SessionId,
  leaseUntil: instantFromEpochMs(1_000_000),
});
const routes: MountedMemberRoute[] = ['guest', 'key', 'unlocked'].map(member => ({
  method: 'GET',
  path: `/v1/shared/${member}`,
  member: member as MountedMemberRoute['member'],
  noStore: true,
  audit: { skip: 'read' },
  guard: { none: 'no private text' },
  owner,
  handle: async () => jsonResponse({ ok: true }),
}));
test('the dispatcher keeps guest and member routes separate even with a permissive admission stand-in', async () => {
  const admission = recordingAdmission();
  const table = new Dispatcher(
    { admission: () => admission, outputGuard: () => undefined, version: '5' },
    { routes: [], sockets: [], memberRoutes: routes },
  );
  for (const kind of ['guest', 'member', 'device'] as const)
    for (const route of routes) {
      const response = await table.dispatch({ ...request('GET', route.path), principal: principal(kind) });
      const allowed = kind !== 'device' && (kind === 'guest') === (route.member === 'guest');
      expect(response.status).toBe(allowed ? 200 : kind === 'device' ? 404 : 403);
    }
});
test('guest main-table sweep refuses every minimum with admission present or absent', async () => {
  for (const admission of [recordingAdmission(), undefined]) {
    const table = new Dispatcher(
      { admission: () => admission, outputGuard: () => undefined, version: '5' },
      {
        routes: ['none', 'authenticated', 'operator', 'admin-token'].map(minimum => ({
          method: 'GET',
          path: `/v1/${minimum}`,
          minimum: minimum as 'none',
          caller: 'any',
          audit: { skip: 'read' },
          guard: { none: 'test' },
          owner,
          handle: async () => jsonResponse({}),
        })),
        sockets: [],
        memberRoutes: routes,
      },
    );
    for (const minimum of ['none', 'authenticated', 'operator', 'admin-token', 'unknown'])
      expect(
        (await table.dispatch({ ...request('GET', `/v1/${minimum}`), principal: principal('guest') })).status,
      ).toBe(403);
  }
});
