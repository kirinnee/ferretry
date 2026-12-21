import { expect, test } from 'bun:test';
import type {
  ApiRequest,
  CallStanding,
  PolicyRef,
  RecordedCall,
  ScopedRoute,
  SessionId,
} from '@ferretry/kernel/contract';
import { AUDIT_KINDS, auditKind } from '../../../../contract/index.ts';
import { recordedCallDraft } from '../../../../daemon/lib/audit/recorder.ts';
import { AUDITED_ROUTES } from '../../../../daemon/lib/audit/routes.ts';

const ID = `cat_${'a'.repeat(22)}`;
const ANY = auditKind('fleet.configured') as PolicyRef<'audit'>;
const device: CallStanding = {
  credential: {
    kind: 'authenticated',
    tokenClass: 'device',
    principal: {
      kind: 'device',
      holder: 'phone' as never,
      session: 's-phone' as SessionId,
      leaseUntil: '2026-11-07T12:15:00.000Z' as never,
    },
  },
};
const host: CallStanding = { credential: { kind: 'authenticated', tokenClass: 'admin' } };
const told = (method: string, path: string, standing: CallStanding, body: unknown): RecordedCall => ({
  table: 'route',
  descriptor: {
    method,
    path,
    minimum: 'operator',
    caller: 'person',
    audit: { record: ANY },
    guard: { none: 't' },
  } as ScopedRoute,
  request: {
    method,
    path,
    query: new Map(),
    headers: new Map(),
    arrival: { kind: 'carried', carrier: 'relay' },
    text: async () => {
      throw new Error('the record never reads the request body');
    },
  } as unknown as ApiRequest,
  params: new Map([['id', ID]]),
  standing,
  actor: 'owner-tools',
  status: 200,
  response: { status: 200, headers: new Map(), body: JSON.stringify(body) },
});

test('making a registry public or private names the device that did it, never an anonymous caller', () => {
  for (const visibility of ['public', 'members']) {
    const draft = recordedCallDraft(
      told('PUT', '/v1/registries/:id/visibility', device, { id: ID, visibility, revision: 3 }),
    );
    expect(draft).toMatchObject({
      event: AUDIT_KINDS['registry.public.changed'],
      actor: { kind: 'device', deviceId: 'phone' },
      subject: ID,
      outcome: 'succeeded',
      detail: { visibility },
    });
  }
  const atHost = recordedCallDraft(
    told('PUT', '/v1/registries/:id/visibility', host, { id: ID, visibility: 'public' }),
  );
  expect(atHost?.actor).toEqual({ kind: 'host' });
});

test('the narrowing PATCH names the device and the visibility it set', () => {
  const draft = recordedCallDraft(
    told('PATCH', '/v1/registries/:id', device, { id: ID, visibility: 'members', revision: 4, role: 'default' }),
  );
  expect(draft).toMatchObject({
    event: AUDIT_KINDS['registry.changed'],
    actor: { kind: 'device', deviceId: 'phone' },
    detail: { visibility: 'members' },
  });
});

test('both visibility routes have a rule', () => {
  const keys = AUDITED_ROUTES.map(rule => `${rule.method} ${rule.path}`);
  expect(keys).toContain('PUT /v1/registries/:id/visibility');
  expect(keys).toContain('PATCH /v1/registries/:id');
});
