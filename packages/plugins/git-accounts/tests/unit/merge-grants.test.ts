/**
 * The old per-session merge grants (ended by D18): no grant can be given, the records written before are listed only to say
 * they ended and can be deleted by the owner, and the verbs say the same.
 */
import { describe, expect, test } from 'bun:test';
import { deviceStanding, ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import type { PluginClient, VerbHandler } from '@ferretry/kernel/manifest';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import cli from '../../cli/index.ts';
import { MERGE_GRANTS_ENDED, MERGE_GRANTS_ENDED_WITHOUT_TOPICS, MergeGrantsState } from '../../contract/index.ts';
import { mergeGrantRoutes } from '../../daemon/features/merge-consent/grant-routes.ts';
import { EndedGrants } from '../../daemon/features/merge-consent/grants.ts';
import manifest from '../../manifest.ts';

const PROJECT = '00000000-0000-4000-8000-000000000001';
const record = (ferret: string, at = '2026-12-16T12:00:00.000Z') => ({ ferret, project: PROJECT, by: 'host', at });

async function setup(topicsLive?: () => boolean) {
  const state = new MemoryStateFolder().port([MergeGrantsState]);
  const write = async (name: string, grant: ReturnType<typeof record>): Promise<void> => {
    await state.write(MergeGrantsState, { format: 1, grant }, name);
  };
  const grants = new EndedGrants(state);
  const routes = mergeGrantRoutes({
    grants,
    ...(topicsLive === undefined ? {} : { topicsLive }),
    resolve: async reference =>
      reference === 'jonas'
        ? { kind: 'ferret', id: 'lead-1' }
        : reference === 'twin'
          ? { kind: 'ambiguous', message: 'two ferrets hold that name' }
          : { kind: 'unknown' },
  });
  const call = (standing: object, ferret = ''): CallContext =>
    ({ ...standing, params: new Map([['ferret', ferret]]) }) as unknown as CallContext;
  return { state, write, grants, routes, call };
}

const refusal = async (run: () => Promise<unknown>): Promise<ApiError> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};
const grantsOf = (response: { readonly body: unknown }) =>
  (JSON.parse(String(response.body)) as { grants: unknown[] }).grants;
const PUT = 'PUT /v1/git-accounts/merge-grants/:ferret' as const;
const DELETE = 'DELETE /v1/git-accounts/merge-grants/:ferret' as const;
const LIST = 'GET /v1/git-accounts/merge-grants' as const;

describe('the old session grants are only history now', () => {
  test('the manifest still makes every route a person’s, and a write needs secrets.configure', () => {
    const declared = new Map(manifest.actions.routes.map(route => [route.key, route]));
    for (const key of [PUT, DELETE]) {
      expect(declared.get(key)?.caller).toBe('person');
      expect(declared.get(key)?.capability).toEqual({ capability: 'secrets', axis: 'configure' } as never);
    }
    expect(declared.get(LIST)?.caller).toBe('person');
  });

  test('giving a grant is refused with what replaced it, and writes nothing', async () => {
    const w = await setup();
    for (const who of [ownerStanding(), deviceStanding('phone-1')]) {
      const error = await refusal(() => w.routes[PUT](w.call(who, 'jonas')));
      expect(error.status).toBe(410);
      expect(error.message).toBe(MERGE_GRANTS_ENDED);
    }
    expect(await w.grants.list()).toEqual([]);
  });

  test('with topics off the refusal names no topic and says the owner is asked about each merge', async () => {
    const w = await setup(() => false);
    const error = await refusal(() => w.routes[PUT](w.call(ownerStanding(), 'jonas')));
    expect(error.status).toBe(410);
    expect(error.message).toBe(MERGE_GRANTS_ENDED_WITHOUT_TOPICS);
    expect(error.message).not.toMatch(/topic/iu);
  });

  test('the old records are listed oldest first', async () => {
    const w = await setup();
    await w.write('b', record('b', '2026-12-16T12:00:02.000Z'));
    await w.write('a', record('a', '2026-12-16T12:00:01.000Z'));
    expect(grantsOf(await w.routes[LIST](w.call(ownerStanding())))).toEqual([
      record('a', '2026-12-16T12:00:01.000Z'),
      record('b', '2026-12-16T12:00:02.000Z'),
    ]);
  });

  test('a damaged record says nothing', async () => {
    for (const read of [async () => ({ ok: false }), async () => Promise.reject(new Error('disk'))])
      expect(await new EndedGrants({ list: async () => ['bad.json'], read } as never).list()).toEqual([]);
  });

  test('a state folder that cannot be listed lists nothing', async () => {
    const grants = new EndedGrants({
      list: async () => {
        throw new Error('disk');
      },
    } as never);
    expect(await grants.list()).toEqual([]);
  });

  test('the owner deletes a record by callsign, or by the id it was filed under when Ferrets no longer lists it', async () => {
    const w = await setup();
    await w.write('lead-1', record('lead-1'));
    await w.write('gone-9', record('gone-9'));
    await w.routes[DELETE](w.call(ownerStanding(), 'jonas'));
    expect(grantsOf(await w.routes[DELETE](w.call(ownerStanding(), 'gone-9')))).toEqual([]);
    await w.grants.remove('../escape');
  });

  test('an ambiguous name and a name that is no ferret id are refused', async () => {
    const w = await setup();
    expect((await refusal(() => w.routes[DELETE](w.call(ownerStanding(), 'twin')))).status).toBe(409);
    expect((await refusal(() => w.routes[DELETE](w.call(ownerStanding(), 'a b')))).status).toBe(404);
  });

  test('a ferret reads, gives and deletes nothing', async () => {
    const w = await setup();
    await w.write('lead-1', record('lead-1'));
    const stand = ferretStanding('lead-1' as never);
    for (const route of [PUT, DELETE, LIST] as const)
      expect((await refusal(() => w.routes[route](w.call(stand, 'jonas')))).status).toBe(403);
    expect(await w.grants.list()).toHaveLength(1);
  });
});

describe('fy merge grant | revoke | grants', () => {
  const run = async (verb: string, args: string[], options: Record<string, string | boolean> = {}, fail?: Error) => {
    const calls: { route: string; options: unknown }[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const client = {
      call: async (route: string, callOptions: unknown) => {
        calls.push({ route, options: callOptions });
        if (fail !== undefined) throw fail;
        return { grants: options.json === true || args.length > 0 ? [record('lead-1')] : [] };
      },
    } as unknown as PluginClient;
    const half = cli.build?.({
      manifest: cli.manifest,
      client,
      io: { out: text => void out.push(text), err: text => void err.push(text), isTty: false },
    });
    const code = await (half?.verbs as Record<string, VerbHandler> | undefined)?.[verb]?.({ args, options });
    return { code, calls, out: out.join('\n'), err: err.join('\n') };
  };

  test('grant fails with the daemon’s sentence about what replaced it', async () => {
    const answer = await run('merge grant', ['lead-1'], {}, new Error(MERGE_GRANTS_ENDED));
    expect(answer.code).toBe(1);
    expect(answer.err).toContain('fy topic autonomy <id> own');
    expect(answer.calls).toEqual([
      {
        route: PUT,
        options: { params: { ferret: 'lead-1' }, headers: { 'x-fy-request-id': expect.any(String) } },
      },
    ]);
  });

  test('revoke deletes the record, and grants says the records allow nothing', async () => {
    const revoked = await run('merge revoke', ['lead-1']);
    expect(revoked.calls[0]).toMatchObject({
      route: DELETE,
      options: { headers: { 'x-fy-request-id': expect.any(String) } },
    });
    expect(revoked.out).toContain('Deleted the old record of lead-1.');
    expect(revoked.out).toContain('none of which allows anything');
    expect((await run('merge grants', [])).out).toContain('No old session grant records.');
    expect((await run('merge grants', [], { json: true })).out).toContain('"grants"');
  });

  test('naming no ferret is a usage error, and a refusal from the daemon fails the verb', async () => {
    expect((await run('merge grant', [])).code).toBe(2);
    expect((await run('merge revoke', [])).code).toBe(2);
    expect((await run('merge revoke', ['x'], {}, new Error('no'))).code).toBe(1);
    expect((await run('merge grants', [], {}, new Error('no'))).code).toBe(1);
  });
});
