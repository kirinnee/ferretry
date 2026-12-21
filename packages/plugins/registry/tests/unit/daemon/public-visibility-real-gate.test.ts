/**
 * Making a registry public, through the REAL Gate admission and the manifest's own declared route: the one-use
 * `publish-registry` passkey proof is demanded of EVERY caller — the host's admin token, a ferret's credential and a
 * governed device alike — and only a governed device that proved it can publish, once.
 */
import { describe, expect, it } from 'bun:test';
import {
  CAPABILITIES,
  DEFAULT_CAPABILITY_GRANTS,
  DEFAULT_GATE_CONFIG,
  STEP_UP_ACTS,
} from '@ferretry/core-gate/contract';
import type { ApiResponse } from '@ferretry/kernel/contract';
import {
  ADMIN,
  admit,
  declaredRoute,
  FERRET_TOKEN,
  local,
  request,
  world,
  type World,
} from '../../../../../core/gate/tests/unit/daemon/support.ts';
import { registryPublicRoutes } from '../../../daemon/lib/routes/registry-public.ts';

const ID = `cat_${'a'.repeat(22)}`;
const subject = { deviceId: 'phone', appSession: 's-phone' };
const KEY = 'PUT /v1/registries/:id/visibility';

function rig() {
  const w = world({
    policy: {
      ...DEFAULT_GATE_CONFIG,
      grants: { ...DEFAULT_CAPABILITY_GRANTS, sharing: { use: true, configure: true } },
    },
  });
  w.enrol('phone');
  const changes: string[] = [];
  const routes = registryPublicRoutes({
    registries: {
      publicRegistry: async () => false,
      setVisibility: async (id, visibility) => {
        changes.push(`${id}:${visibility}`);
        return { id, visibility };
      },
    },
    target: () => ({ kind: 'unavailable', reason: 'none' }),
  });
  const route = routes.find(candidate => `${candidate.method} ${candidate.path}` === KEY)!;
  /** Admits the call through Gate as the declared route asks, then runs the real handler with Gate's own standing. */
  const put = async (
    who: Parameters<typeof request>[0],
    visibility: 'public' | 'members',
  ): Promise<{ status: number; code?: string }> => {
    const declared = await declaredRoute(KEY);
    const call = { ...request({ method: 'PUT', path: KEY, ...who }), text: async () => JSON.stringify({ visibility }) };
    const decision = (w as World).gate.admit({
      table: 'route',
      descriptor: declared,
      request: call,
      params: new Map([['id', ID]]),
    });
    if (decision.outcome !== 'admitted') {
      const body = JSON.parse(String(decision.response.body)) as { code?: string };
      return { status: decision.response.status, code: body.code };
    }
    const context = { request: call, params: new Map([['id', ID]]), ...decision.standing };
    try {
      const answered: ApiResponse = await route.handle(context as never);
      const body = JSON.parse(answered.body) as { code?: string };
      return { status: answered.status, code: body.code };
    } catch (error) {
      const refused = error as { status?: number; code?: string };
      return { status: refused.status ?? 500, code: refused.code };
    }
  };
  return { w, put, changes };
}

describe('publishing a registry always takes a fresh publish-registry passkey proof', () => {
  it('the declared route asks sharing.configure, and the host admin token over loopback has no proof to give', async () => {
    const declared = await declaredRoute(KEY);
    expect(declared.capability).toEqual({ capability: CAPABILITIES.sharing, axis: 'configure' });
    const r = rig();
    const refused = await r.put({ bearer: ADMIN, arrival: local() }, 'public');
    expect(refused).toEqual({ status: 403, code: 'grant_step_up_required' });
    expect(r.changes).toEqual([]);
  });

  it('a ferret credential is refused and nothing changes', async () => {
    const r = rig();
    const refused = await r.put({ bearer: FERRET_TOKEN, arrival: local(true) }, 'public');
    expect(refused.status).toBe(403);
    expect(r.changes).toEqual([]);
  });

  it('a governed device with sharing.configure but no fresh proof is refused, with the proof it is allowed once', async () => {
    const r = rig();
    expect(await r.put({ device: 'phone' }, 'public')).toEqual({ status: 403, code: 'grant_step_up_required' });
    expect(r.changes).toEqual([]);
    r.w.stepUps.grant(subject, true, STEP_UP_ACTS.publishRegistry);
    expect((await r.put({ device: 'phone' }, 'public')).status).toBe(200);
    expect(r.changes).toEqual([`${ID}:public`]);
    // The proof was taken: a second publication needs a new one.
    expect(await r.put({ device: 'phone' }, 'public')).toEqual({ status: 403, code: 'grant_step_up_required' });
    expect(r.changes).toEqual([`${ID}:public`]);
  });

  it('another act’s proof does not publish', async () => {
    const r = rig();
    r.w.stepUps.grant(subject, true, STEP_UP_ACTS.shareRegistry);
    expect((await r.put({ device: 'phone' }, 'public')).status).toBe(403);
    expect(r.changes).toEqual([]);
  });

  it('going private narrows access and asks no passkey, from the host or a device', async () => {
    const r = rig();
    expect((await r.put({ bearer: ADMIN, arrival: local() }, 'members')).status).toBe(200);
    expect((await r.put({ device: 'phone' }, 'members')).status).toBe(200);
    expect(r.changes).toEqual([`${ID}:members`, `${ID}:members`]);
  });
});
