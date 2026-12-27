/**
 * The three repository routes through the REAL gate and the real git-accounts daemon over a stand-in GitHub: a ferret, the Warden's
 * token and a device without the right are refused and GitHub is never asked for the list; a person's device goes.
 */
import { describe, expect, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import { device, ferret, owner, testHost, warden } from '@ferretry/kernel/testing';
import daemon from '../../daemon/index.ts';
import { FAKE_TOKEN, FakeGithub } from './fake-github.ts';
import { ghHost } from './gh-host.ts';

const REPO = {
  id: 77,
  name: 'timetable',
  owner: { login: 'octo-fake', type: 'User' },
  private: true,
  fork: false,
  archived: false,
  pushed_at: '2026-12-26T10:00:00Z',
  default_branch: 'main',
  size: 10,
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
  github.repos = [REPO];
  const listCalls = () => github.calls('api.github.com', '/user/repos').length;
  return { host, github, listCalls };
}

const ID = 'github-4242';
const ROUTES = [
  ['GET', `/v1/git-accounts/${ID}/repositories`, undefined],
  ['POST', `/v1/git-accounts/${ID}/repositories/refresh`, {}],
  ['POST', `/v1/git-accounts/${ID}/repositories/search`, { words: 'time' }],
] as const;

describe("the repository routes are a person's", () => {
  test("a ferret, the Warden's token and a device without the right are refused, and GitHub is never asked for the list", async () => {
    const { host, listCalls } = await boot();
    for (const [method, path, body] of ROUTES) {
      for (const as of [ferret('F1'), warden(), device('phone', ['fleet'])]) {
        const answer = await host.request(method, path, { ...(body === undefined ? {} : { body }), as });
        expect(answer.status).toBe(403);
      }
    }
    expect(listCalls()).toBe(0);
    await host.stop();
  });

  test("a person's device with the right goes: the list comes back, the token is nowhere in it", async () => {
    const { host, listCalls } = await boot();
    const answer = await host.request('GET', `/v1/git-accounts/${ID}/repositories`, {
      as: device('phone', ['secrets']),
    });
    expect(answer.status).toBe(200);
    const list = answer.json<{ repositories: { id: number; address: string }[] }>();
    expect(list.repositories.map(row => [row.id, row.address])).toEqual([
      [77, 'https://github.com/octo-fake/timetable'],
    ]);
    expect(answer.body).not.toContain(FAKE_TOKEN);
    expect(listCalls()).toBe(1);
    const again = await host.request('GET', `/v1/git-accounts/${ID}/repositories`, { as: owner() });
    expect(again.status).toBe(200);
    expect(listCalls()).toBe(1);
    await host.stop();
  });
});
