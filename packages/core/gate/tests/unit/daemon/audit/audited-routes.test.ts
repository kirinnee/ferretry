import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import type { ApiRequest, CallStanding, PolicyRef, RecordedCall, ScopedRoute } from '@ferretry/kernel/contract';
import { auditKind } from '../../../../contract/index.ts';
import { recordedCallDraft } from '../../../../daemon/lib/audit/recorder.ts';
import { AUDITED_ROUTES } from '../../../../daemon/lib/audit/routes.ts';
import { loadManifests, loadWorkspace } from '../../../../../../../scripts/gen/lib/workspace.ts';

const ROOT = resolve(import.meta.dir, '../../../../../../..');

/**
 * Rules whose route another piece has yet to declare. Each names its owner; the entry goes the day the route is
 * declared (the test below fails if a listed rule already matches), so this list can only shrink.
 */
const PENDING: Readonly<Record<string, string>> = {};

/** Every declared route, socket, member route and agent tool by `METHOD path`, with whether its descriptor records. */
async function declaredRoutes(): Promise<ReadonlyMap<string, { readonly records: boolean }>> {
  const { loaded, failures } = await loadManifests(loadWorkspace(ROOT));
  expect(failures).toEqual([]);
  const keys = new Map<string, { readonly records: boolean }>();
  for (const { manifest } of loaded) {
    for (const r of [
      ...(manifest.actions?.routes ?? []),
      ...(manifest.actions?.sockets ?? []),
      ...(manifest.actions?.memberRoutes ?? []),
    ])
      keys.set(`${r.method} ${r.path}`, { records: 'record' in r.audit });
    // A tool's call is told under `POST /v1/tools/<plugin>/<tool>` (the kernel's `callTool`).
    for (const t of manifest.actions?.agentTools ?? [])
      keys.set(`POST /v1/tools/${manifest.id}/${t.name}`, { records: 'record' in t.audit });
  }
  return keys;
}

const ANY_KIND = auditKind('fleet.configured') as PolicyRef<'audit'>;
const owner: CallStanding = { credential: { kind: 'authenticated', tokenClass: 'admin' } };

function told(method: string, path: string, params: Readonly<Record<string, string>>): RecordedCall {
  const request = {
    method,
    path,
    query: new Map(),
    headers: new Map(),
    arrival: { kind: 'local', privileged: false },
    text: async () => {
      throw new Error('the record never reads the request body');
    },
  } as unknown as ApiRequest;
  return {
    table: 'route',
    descriptor: {
      method,
      path,
      minimum: 'operator',
      caller: 'any',
      audit: { record: ANY_KIND },
      guard: { none: 't' },
    } as ScopedRoute,
    request,
    params: new Map(Object.entries(params)),
    standing: owner,
    actor: 'owner-tools',
    status: 200,
    response: { status: 200, headers: new Map(), body: '{}' },
  };
}

describe('the audited-route table names routes that exist', () => {
  test('every AUDITED_ROUTES rule matches a descriptor some manifest declares, bar the pending ones named above', async () => {
    const declared = await declaredRoutes();
    const dead = AUDITED_ROUTES.map(rule => `${rule.method} ${rule.path}`).filter(
      key => !declared.has(key) && !(key in PENDING),
    );
    expect(dead).toEqual([]);
  });

  test('every rule’s descriptor declares audit.record, so the rule can fire, bar the pending ones named above', async () => {
    const declared = await declaredRoutes();
    const silent = AUDITED_ROUTES.map(rule => `${rule.method} ${rule.path}`).filter(
      key => declared.get(key)?.records === false && !(key in PENDING),
    );
    expect(silent).toEqual([]);
  });

  test('a pending rule is dropped from the list once its route is declared and records', async () => {
    const declared = await declaredRoutes();
    const stillPending = Object.keys(PENDING).filter(key => {
      const route = declared.get(key);
      return route === undefined || !route.records;
    });
    expect(Object.keys(PENDING).filter(key => !stillPending.includes(key))).toEqual([]);
    const rules = new Set(AUDITED_ROUTES.map(rule => `${rule.method} ${rule.path}`));
    expect(Object.keys(PENDING).filter(key => !rules.has(key))).toEqual([]);
  });

  test('no rule is written twice', () => {
    const keys = AUDITED_ROUTES.map(rule => `${rule.method} ${rule.path}`);
    expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([]);
  });
});

describe('a send or a queue edit is recorded against the ferret it acted on, as today', () => {
  const ferret = 'F12';
  const cases: readonly [string, string, string, string, string][] = [
    ['send retry', 'POST', '/v1/ferrets/:ferretId/sends/:sendId/retry', 'sendId', 'send-retry'],
    ['send cancel', 'POST', '/v1/ferrets/:ferretId/sends/:sendId/cancel', 'sendId', 'send-cancel'],
    ['send enter', 'POST', '/v1/ferrets/:ferretId/sends/:sendId/enter', 'sendId', 'send-enter'],
    ['queue edit', 'PATCH', '/v1/ferrets/:ferretId/queue/:messageId', 'messageId', 'queue-edit'],
    ['queue cancel', 'DELETE', '/v1/ferrets/:ferretId/queue/:messageId', 'messageId', 'queue-cancel'],
  ];
  for (const [name, method, path, other, action] of cases)
    test(`${name} names the ferret as the subject, not ${other}, with its action`, () => {
      const draft = recordedCallDraft(told(method, path, { ferretId: ferret, [other]: 'x9' }));
      expect(draft?.subject).toBe(ferret);
      expect(draft?.detail).toMatchObject({ action });
    });
});

describe('an agent’s config call is recorded as today’s route was (round-2 review N2)', () => {
  const ferretStanding: CallStanding = {
    credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: 'wren' } as CallStanding['credential'],
  };
  test('R-0244 POST /v1/agent/config is not recorded by the Dispatcher (no standing there): its handler records as the tool', async () => {
    const declared = await declaredRoutes();
    expect(declared.get('POST /v1/agent/config')).toEqual({ records: false });
    expect(AUDITED_ROUTES.some(rule => rule.path === '/v1/agent/config')).toBe(false);
  });
  for (const path of [
    '/v1/tools/kernel/config_read',
    '/v1/tools/kernel/config_validate',
    '/v1/tools/kernel/config_write',
  ])
    test(`R-0244 T-0034 POST ${path} is fleet.configured with action agent-config, and nothing from the body`, async () => {
      const declared = await declaredRoutes();
      expect(declared.get(`POST ${path}`)).toEqual({ records: true });
      const draft = recordedCallDraft({ ...told('POST', path, {}), standing: ferretStanding });
      expect(draft?.event).toBe(auditKind('fleet.configured'));
      expect(draft?.outcome).toBe('succeeded');
      expect(draft?.detail).toEqual({ action: 'agent-config', by: 'agent', ferret: 'wren', status: 200 });
      expect(draft?.subject).toBeUndefined();
    });
});

describe("an app call is recorded against its ferret, with the tool's name and nothing of the arguments", () => {
  test('the subject is the ferret (not the app hash), the tool comes from the answer, and the body is never read', () => {
    const path = '/v1/ferrets/:ferretId/apps/:sha256/call';
    const call = told('POST', path, { ferretId: 'F12', sha256: 'a'.repeat(64) });
    const draft = recordedCallDraft({
      ...call,
      response: {
        status: 200,
        headers: new Map(),
        body: JSON.stringify({ result: { content: [{ type: 'text', text: 'SECRET' }] }, tool: 'refresh-time' }),
      },
    } as RecordedCall);
    expect(draft?.event).toBe(auditKind('ferretry-harness.app-called'));
    expect(draft?.subject).toBe('F12');
    expect(draft?.detail).toEqual({ tool: 'refresh-time', status: 200 });
    expect(JSON.stringify(draft)).not.toContain('SECRET');
  });
});

describe('DELETE /v1/config/file is told like PUT', () => {
  test('a removal is fleet.configured with action config-remove, and nothing from the body', () => {
    const rule = AUDITED_ROUTES.find(entry => entry.method === 'DELETE' && entry.path === '/v1/config/file');
    expect(rule?.event).toBe('fleet.configured');
    expect(rule?.detail).toEqual({ action: 'config-remove' });
  });
});

describe('PATCH /v1/ferrets/agent-control is told like PUT /v1/config/file: one entry, names only', () => {
  test('a save of one switch is fleet.configured with action agent-control-save, and nothing from the body', async () => {
    const declared = await declaredRoutes();
    expect(declared.get('PATCH /v1/ferrets/agent-control')).toEqual({ records: true });
    const rule = AUDITED_ROUTES.find(entry => entry.method === 'PATCH' && entry.path === '/v1/ferrets/agent-control');
    expect(rule?.event).toBe('fleet.configured');
    expect(rule?.detail).toEqual({ action: 'agent-control-save' });
    const draft = recordedCallDraft({
      ...told('PATCH', '/v1/ferrets/agent-control', {}),
      response: {
        status: 200,
        headers: new Map(),
        body: JSON.stringify({ agentControl: { browsers: false }, waiting: ['SECRET words of a ferret'] }),
      },
    } as RecordedCall);
    expect(draft?.event).toBe(auditKind('fleet.configured'));
    expect(draft?.detail).toMatchObject({ action: 'agent-control-save' });
    expect(JSON.stringify(draft)).not.toContain('SECRET');
    expect(JSON.stringify(draft)).not.toContain('browsers');
  });
});

describe('PATCH /v1/usage/budget is told like PUT /v1/config/file: one entry, names only', () => {
  test('a save of one login’s budget is fleet.configured with action budget-save, and nothing from the body or the answer', async () => {
    const declared = await declaredRoutes();
    expect(declared.get('PATCH /v1/usage/budget')).toEqual({ records: true });
    const rule = AUDITED_ROUTES.find(entry => entry.method === 'PATCH' && entry.path === '/v1/usage/budget');
    expect(rule?.event).toBe('fleet.configured');
    expect(rule?.detail).toEqual({ action: 'budget-save' });
    const draft = recordedCallDraft({
      ...told('PATCH', '/v1/usage/budget', {}),
      response: {
        status: 200,
        headers: new Map(),
        body: JSON.stringify({
          budgets: { 'secret-login': { daily: { hard: 4242 } } },
          waiting: ['SECRET words of a ferret'],
        }),
      },
    } as RecordedCall);
    expect(draft?.event).toBe(auditKind('fleet.configured'));
    expect(draft?.detail).toMatchObject({ action: 'budget-save' });
    expect(JSON.stringify(draft)).not.toContain('SECRET');
    expect(JSON.stringify(draft)).not.toContain('secret-login');
    expect(JSON.stringify(draft)).not.toContain('4242');
  });
});

describe('every route that changes the secret store is audited (a delete once left no record)', () => {
  const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
  /** Mutations under `/v1/secrets`; the named owner reveal uses POST to select a read, and records in its holder. */
  async function secretWrites(): Promise<readonly { method: string; path: string }[]> {
    const declared = await declaredRoutes();
    return [...declared.keys()]
      .map(key => ({ method: key.split(' ')[0] as string, path: key.split(' ')[1] as string }))
      .filter(
        route =>
          MUTATING.has(route.method) &&
          (route.path === '/v1/secrets' || route.path.startsWith('/v1/secrets/')) &&
          !(route.method === 'POST' && route.path === '/v1/secrets/reveal'),
      );
  }

  test('owner reveal is the named read, audited once by its holder rather than as a store mutation', async () => {
    const declared = await declaredRoutes();
    expect(declared.get('POST /v1/secrets/reveal')).toEqual({ records: false });
    expect(AUDITED_ROUTES.some(route => route.method === 'POST' && route.path === '/v1/secrets/reveal')).toBe(false);
    expect((await secretWrites()).some(route => route.path === '/v1/secrets/reveal')).toBe(false);
  });

  test('the table is not empty: put, delete and the import and export routes are all found', async () => {
    const found = (await secretWrites()).map(route => `${route.method} ${route.path}`);
    expect(found).toContain('POST /v1/secrets');
    expect(found).toContain('DELETE /v1/secrets/:name');
    expect(found.length).toBeGreaterThanOrEqual(5);
  });

  test('each declares audit.record, has a rule in the audited-route table, and that rule writes a record without a value', async () => {
    const declared = await declaredRoutes();
    for (const { method, path } of await secretWrites()) {
      const key = `${method} ${path}`;
      expect(declared.get(key)?.records, `${key} declares no audit.record`).toBe(true);
      const rule = AUDITED_ROUTES.find(entry => entry.method === method && entry.path === path);
      expect(rule, `${key} has no rule in AUDITED_ROUTES`).toBeDefined();
      expect(['secrets.changed', 'secrets.used'], `${key} is recorded as the wrong kind`).toContain(rule?.event ?? '');
      const params = Object.fromEntries([...path.matchAll(/:(\w+)/gu)].map(match => [match[1] as string, 'X1']));
      const told_ = told(method, path, params);
      const draft = recordedCallDraft({
        ...told_,
        response: {
          status: 200,
          headers: new Map(),
          body: JSON.stringify({ name: 'N', removed: true, value: 'hunter2' }),
        },
      } as RecordedCall);
      expect(draft, `${key} writes no record`).toBeDefined();
      expect(draft?.outcome).toBe('succeeded');
      expect(JSON.stringify(draft)).not.toContain('hunter2');
    }
  });

  test('a delete names the secret and what was done, and nothing else', () => {
    const draft = recordedCallDraft({
      ...told('DELETE', '/v1/secrets/:name', { name: 'PROXY_PASSWORD_2' }),
      response: { status: 200, headers: new Map(), body: JSON.stringify({ name: 'PROXY_PASSWORD_2', removed: true }) },
    } as RecordedCall);
    expect(draft?.event).toBe(auditKind('secrets.changed'));
    expect(draft?.subject).toBe('PROXY_PASSWORD_2');
    expect(draft?.detail).toEqual({ action: 'delete', name: 'PROXY_PASSWORD_2', status: 200 });
  });
});
