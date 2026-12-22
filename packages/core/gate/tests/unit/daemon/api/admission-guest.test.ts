import { expect, test } from 'bun:test';
import type { ApiRequest, HolderId, MemberRouteDescriptor } from '@ferretry/kernel/contract';
import { descriptor, request, world } from '../support.ts';

const route = (member: MemberRouteDescriptor['member']): MemberRouteDescriptor => ({
  method: 'GET',
  path: '/v1/shared/public/:registryId/manifest',
  member,
  registry: 'path',
  noStore: true,
  audit: { skip: 'a read' },
  guard: { none: 'no private text' },
});
const call = (kind: 'guest' | 'member'): ApiRequest => {
  const r = request({ member: 'guest:one' });
  return { ...r, principal: { ...r.principal!, kind } };
};
const status = (answer: ReturnType<ReturnType<typeof world>['gate']['admitMember']>) =>
  answer.outcome === 'admitted' ? 200 : answer.response.status;
function setup() {
  const w = world();
  w.members.standing = () => ({ kind: 'member', holder: 'guest:one' as HolderId, registries: ['one'] }) as never;
  return w;
}
test('guest standing comes from member credentials with no unlock and is limited to its one registry', () => {
  const w = setup();
  expect(
    status(
      w.gate.admitMember({
        table: 'member',
        descriptor: route('guest'),
        request: call('guest'),
        params: new Map([['registryId', 'one']]),
      }),
    ),
  ).toBe(200);
  expect(
    status(
      w.gate.admitMember({
        table: 'member',
        descriptor: route('guest'),
        request: call('guest'),
        params: new Map([['registryId', 'other']]),
      }),
    ),
  ).toBe(404);
  w.members.standing = () => 'unknown';
  expect(
    status(
      w.gate.admitMember({
        table: 'member',
        descriptor: route('guest'),
        request: call('guest'),
        params: new Map([['registryId', 'one']]),
      }),
    ),
  ).toBe(401);
});
test('guest and member standings never cross route kinds in either direction', () => {
  const w = setup();
  for (const [kind, member] of [
    ['guest', 'key'],
    ['guest', 'unlocked'],
    ['member', 'guest'],
  ] as const)
    expect(
      status(
        w.gate.admitMember({
          table: 'member',
          descriptor: route(member),
          request: call(kind),
          params: new Map([['registryId', 'one']]),
        }),
      ),
    ).toBe(403);
});
test('a guest is refused by every main-table minimum, public shortcut and viewer projection', () => {
  const w = setup();
  for (const minimum of ['none', 'authenticated', 'operator', 'admin-token'] as const) {
    const answer = w.gate.admit({
      table: 'route',
      descriptor: descriptor({ minimum }),
      request: call('guest'),
      params: new Map(),
    });
    expect(answer.outcome === 'refused' && answer.response.status).toBe(403);
  }
  expect(
    w.gate.project(call('guest'), { protocol: 1, plugins: [{ id: 'alpha', on: true, contract: 'hash' }] }, {
      alpha: {},
    } as never).plugins,
  ).toEqual([]);
});
