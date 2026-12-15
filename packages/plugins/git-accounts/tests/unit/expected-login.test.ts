/**
 * B5-19 S7: a sign-in that names the login it is for. Approval by anyone else is refused, and NOTHING is stored: no
 * account in the list, no token in the sealed document, no key. An unnamed flow behaves as before.
 */
import { describe, expect, test } from 'bun:test';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { SealedDocumentDef, SealedDocumentHandle } from '@ferretry/core-vault/contract';
import { FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import type { StatePort } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import { GIT_ACCOUNT_TOKENS, GitConnectRequestSchema, GitDeviceFlowStatusSchema } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { FAKE_TOKEN, FakeGithub } from './fake-github.ts';
import { ghHost } from './gh-host.ts';

class SpySealed extends FakeSealedDocuments {
  tokens: SealedDocumentHandle | undefined;
  override open(own: StatePort, document: SealedDocumentDef): SealedDocumentHandle {
    const opened = super.open(own, document);
    if (document === GIT_ACCOUNT_TOKENS) this.tokens = opened;
    return opened;
  }
}

async function boot() {
  const github = new FakeGithub();
  github.tokenAnswers = [{ access_token: FAKE_TOKEN, scope: 'read:user repo' }];
  const sealed = new SpySealed();
  const host = await testHost({
    plugins: [daemon],
    ...ghHost(),
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { sealed, gate: new FakeGate() },
    fetch: github.fetch,
    config: { 'git-accounts.yaml': { providers: { github: { clientId: 'Ov23FAKECLIENTID' } } } },
  });
  const connect = async (body: unknown) => {
    const flow = (await host.request('POST', '/v1/git-accounts/github/device', { body })).json<{ flowId: string }>();
    await host.clock.advance(5000);
    return GitDeviceFlowStatusSchema.parse(
      (await host.request('GET', `/v1/git-accounts/github/device/${flow.flowId}`, {})).json(),
    );
  };
  const list = async () => (await host.request('GET', '/v1/git-accounts', {})).json<{ login: string }[]>();
  return { host, sealed, connect, list };
}

describe('a sign-in for one login (the fake GitHub signs in as octo-fake)', () => {
  test('approval by someone else is refused: nothing is stored, and the answer says who and who was needed', async () => {
    const { connect, list, sealed } = await boot();
    const status = await connect({ expectedLogin: 'adelphi-liong' });
    expect(status).toEqual({ status: 'wrong_login', expectedLogin: 'adelphi-liong', signedInAs: 'octo-fake' });
    expect(await list()).toEqual([]);
    expect(await sealed.tokens?.names()).toEqual([]);
    // The answer never carries the token, and the same answer comes back if the page asks again.
    expect(JSON.stringify(status)).not.toContain(FAKE_TOKEN);
  });

  test('the right login is connected, whatever its case', async () => {
    const { connect, list } = await boot();
    expect(await connect({ expectedLogin: 'OCTO-fake' })).toEqual({
      status: 'done',
      accountId: 'github-4242',
      login: 'octo-fake',
    });
    expect((await list()).map(account => account.login)).toEqual(['octo-fake']);
  });

  test('no named login: anyone may connect, as before', async () => {
    const { connect, list } = await boot();
    expect((await connect({})).status).toBe('done');
    expect(await list()).toHaveLength(1);
  });

  test('the request names a login as GitHub writes it, and nothing else new', () => {
    expect(GitConnectRequestSchema.parse({ expectedLogin: 'adelphi-liong' }).expectedLogin).toBe('adelphi-liong');
    for (const bad of ['', 'a b', '-lead', 'x'.repeat(40), 'a/b'])
      expect(GitConnectRequestSchema.safeParse({ expectedLogin: bad }).success).toBe(false);
    expect(GitConnectRequestSchema.safeParse({ expectedLogin: 'a', token: 'x' }).success).toBe(false);
  });
});
