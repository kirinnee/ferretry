import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { ownerStanding } from '@ferretry/core-gate/contract/testing';
import { ghRoutes } from '../../daemon/features/gh-run/routes.ts';
import type { GhCaller } from '../../daemon/features/gh-run/gh-runner.ts';
import { projectSettingsLoosens } from '@ferretry/plugin-projects/contract';

describe('a person merging through fy gh holds the same configure authority and passkey as Pulls', () => {
  function setup(allowed: boolean, claim = true, argv: readonly string[] = ['pr', 'merge', '12']) {
    const sent: GhCaller[] = [];
    const demands: unknown[] = [];
    let claims = 0;
    const route = ghRoutes(
      {
        run: async caller => {
          sent.push(caller);
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      },
      {} as never,
    )['POST /v1/git-accounts/gh/run'];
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
    // GitHub's asynchronous merge, auto-merge, queue and branch-merge resources are merges too.
    { argv: ['api', '-X', 'PUT', 'repos/o/r/pulls/12/merge-async'] },
    { argv: ['api', '-X', 'POST', 'repos/o/r/pulls/12/merge-async'] },
    { argv: ['api', '-X', 'POST', 'repos/o/r/pulls/12/auto_merge'] },
    { argv: ['api', '-X', 'PUT', 'repos/o/r/pulls/12/merge%2Dqueue'] },
    { argv: ['api', '-X', 'POST', 'repos/o/r/merge-upstream', '-f', 'branch=main'] },
    { argv: ['api', 'repos/o/r/pulls/12/merge-async', '-f', 'sha=abc'] },
    { argv: ['api', 'graphql', '-f', 'query=mutation { enablePullRequestAutoMerge(input: {}) {clientMutationId} }'] },
  ])('use-only devices cannot merge: %j', async ({ argv }) => {
    const w = setup(false, true, argv);
    expect((await w.route(w.call)).status).toBe(403);
    expect(w.demands).toEqual([{ capability: 'secrets', axis: 'configure', noun: 'Git accounts' }]);
    expect(w.sent).toEqual([]);
  });
  test.each([
    { argv: ['api', '-X', 'PUT', 'repos/o/r/pulls/12/merge-async'] },
    { argv: ['api', '-X', 'POST', 'repos/o/r/pulls/12/auto_merge'] },
  ])('a passkey proof is claimed once for a merge-shaped write, then the runner decides: %j', async ({ argv }) => {
    const w = setup(true, true, argv);
    expect((await w.route(w.call)).status).toBe(200);
    expect(w.sent).toMatchObject([{ personMerge: true }]);
    expect(w.claims()).toBe(1);
  });
  test.each([
    ['pr', 'merge', '--help'],
    ['help', 'pr', 'merge'],
  ])('help text for merging needs no merge authority or passkey: %j', async (...cols: unknown[]) => {
    const argv = cols as string[];
    const w = setup(false, false, argv);
    expect((await w.route(w.call)).status).toBe(200);
    expect(w.demands).toEqual([]);
    expect(w.claims()).toBe(0);
    expect(w.sent[0]).not.toHaveProperty('personMerge');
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
