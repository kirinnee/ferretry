import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { ownerStanding } from '@ferretry/core-gate/contract/testing';
import { ghRunRoutes } from '../../daemon/features/gh-run/routes.ts';
import type { GhCaller } from '../../daemon/features/gh-run/gh-runner.ts';
import { projectSettingsLoosens } from '@ferretry/plugin-projects/contract';

describe('a person merging through fy gh holds the same configure authority and passkey as Pulls', () => {
  function setup(allowed: boolean, claim = true, argv: readonly string[] = ['pr', 'merge', '12']) {
    const sent: GhCaller[] = [];
    const demands: unknown[] = [];
    let claims = 0;
    const route = ghRunRoutes({
      run: async caller => {
        sent.push(caller);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    })['POST /v1/git-accounts/gh/run'];
    const call = {
      ...ownerStanding(),
      request: { text: async () => JSON.stringify({ argv, cwd: '/work' }) },
      governance: {
        governed: true,
        decide: (demand: unknown) => {
          demands.push(demand);
          return allowed ? { allowed: true, refusal: 'granted' } : { allowed: false, refusal: 'device-not-granted' };
        },
      },
      claimStepUp: () => {
        claims++;
        return claim;
      },
    } as unknown as CallContext;
    return { route, call, sent, demands, claims: () => claims };
  }
  test.each([
    { argv: ['pr', 'merge', '12'] },
    { argv: ['api', '-X', 'PUT', 'repos/o/r/pulls/0012/merge'] },
    { argv: ['api', 'graphql', '-f', 'query=mutation { mergePullRequest(input: {}) {clientMutationId} }'] },
  ])('use-only devices cannot merge: %j', async ({ argv }) => {
    const w = setup(false, true, argv);
    expect((await w.route(w.call)).status).toBe(403);
    expect(w.demands).toEqual([{ capability: 'secrets', axis: 'configure' }]);
    expect(w.sent).toEqual([]);
  });
  test('configure without a claimable passkey proof refuses before dispatch', async () => {
    const w = setup(true, false);
    const answer = await w.route(w.call);
    expect(answer.status).toBe(403);
    expect(w.claims()).toBe(1);
    expect(w.sent).toEqual([]);
  });
  test('configure plus a claim authorizes the runner once', async () => {
    const w = setup(true);
    expect((await w.route(w.call)).status).toBe(200);
    expect(w.sent).toMatchObject([{ personMerge: true }]);
    expect(w.claims()).toBe(1);
  });
  test('reads keep the ordinary use authority', async () => {
    const w = setup(false, false, ['pr', 'list']);
    expect((await w.route(w.call)).status).toBe(200);
    expect(w.demands).toEqual([]);
    expect(w.claims()).toBe(0);
  });
});

test('lifting never, including deleting the setting, is a loosening', () => {
  for (const after of [
    undefined,
    {},
    { consent: { merge: 'ask' as const } },
    { consent: { merge: 'always' as const } },
  ])
    expect(projectSettingsLoosens({ consent: { merge: 'never' } }, after)).toHaveLength(1);
  expect(projectSettingsLoosens({ consent: { merge: 'always' } }, { consent: { merge: 'ask' } })).toEqual([]);
});
