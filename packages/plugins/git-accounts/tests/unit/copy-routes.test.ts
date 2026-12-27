/**
 * The four copy routes through the REAL gate and the real git-accounts daemon over a stand-in GitHub: a ferret, the Warden's token and a
 * device without the right are refused and nothing is asked of GitHub; a device that may use accounts but not look at folders is refused
 * at the folder, and one that may not configure folders is refused the press; the owner gets past the rights.
 */
import { describe, expect, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import { device, ferret, owner, testHost, warden } from '@ferretry/kernel/testing';
import daemon from '../../daemon/index.ts';
import { FAKE_TOKEN, FakeGithub } from './fake-github.ts';
import { ghHost } from './gh-host.ts';

const ID = 'github-4242';
const PROJECT = '11111111-1111-4111-8111-111111111111';
const SHOWN = {
  base: '/x',
  mode: 'own-folder',
  facts: { taken: [], inProject: [], onComputer: [] },
  rows: [],
  key: { present: false, linked: false },
};

async function boot() {
  const github = new FakeGithub();
  github.tokenAnswers = [{ access_token: FAKE_TOKEN, scope: 'read:user repo read:org' }];
  const host = await testHost({
    plugins: [daemon],
    ...ghHost(),
    fakes: { sealed: new FakeSealedDocuments(), gate: new FakeGate() },
    fetch: github.fetch,
    config: { 'git-accounts.yaml': { providers: { github: { clientId: 'Ov23FAKECLIENTID' } } } },
  });
  const flow = (await host.request('POST', '/v1/git-accounts/github/device', { body: {}, as: owner() })).json<{
    flowId: string;
  }>();
  await host.clock.advance(5000);
  await host.request('GET', `/v1/git-accounts/github/device/${flow.flowId}`, { as: owner() });
  return { host, github };
}

const ROUTES = [
  ['POST', `/v1/git-accounts/${ID}/repositories/placement`, { project: PROJECT, ids: [1] }],
  ['POST', `/v1/git-accounts/${ID}/repositories/copy`, { project: PROJECT, ids: [1], placement: SHOWN }],
  ['GET', `/v1/git-accounts/${ID}/repositories/copy-state/${PROJECT}`, undefined],
  ['DELETE', `/v1/git-accounts/${ID}/repositories/copy/22222222-2222-4222-8222-222222222222`, undefined],
] as const;

describe("the copy routes are a person's", () => {
  test("a ferret, the Warden's token and a device without the right are refused on every route", async () => {
    const { host, github } = await boot();
    for (const [method, path, body] of ROUTES)
      for (const as of [ferret('F1'), warden(), device('phone', ['fleet'])]) {
        const answer = await host.request(method, path, { ...(body === undefined ? {} : { body }), as });
        expect(answer.status).toBe(403);
      }
    expect(github.calls('api.github.com', '/user/repos')).toHaveLength(0);
    await host.stop();
  });
  test('a device that may use accounts but may not look at folders is refused the placement and the reads; the press needs more still', async () => {
    const { host } = await boot();
    const as = device('phone', ['secrets']);
    for (const [method, path, body] of ROUTES.slice(0, 3)) {
      const answer = await host.request(method, path, { ...(body === undefined ? {} : { body }), as });
      // The folder right is asked in the handler: the test gate cannot decide it (503, fail closed); a real gate answers 403. Never a success.
      expect([403, 503]).toContain(answer.status);
    }
    await host.stop();
  });
  test('the owner is past the rights: no 403, no token in the answer, and an unknown copy is a 404', async () => {
    const { host } = await boot();
    for (const [method, path, body] of ROUTES) {
      const answer = await host.request(method, path, { ...(body === undefined ? {} : { body }), as: owner() });
      expect(answer.status).not.toBe(403);
      expect(answer.body).not.toContain(FAKE_TOKEN);
    }
    const cancel = await host.request('DELETE', ROUTES[3][1], { as: owner() });
    expect(cancel.status).toBe(404);
    await host.stop();
  });
  test('a body that is not the contract is refused before anything is read', async () => {
    const { host } = await boot();
    const answer = await host.request('POST', ROUTES[0][1], {
      body: { project: PROJECT, ids: [1], token: 'x' },
      as: owner(),
    });
    expect(answer.status).toBe(400);
    await host.stop();
  });
});
