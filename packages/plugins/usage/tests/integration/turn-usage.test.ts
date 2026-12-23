import { describe, expect, test } from 'bun:test';
import { type FerretId } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import usage from '../../daemon/index.ts';
import { conversationWithRequests, requestOf } from '../support/index-conversation.ts';

// M4: Usage reads what a finished ferret spent from Context's fold, through Conversation's per-turn transcript read. A ferret whose
// transcript can be read is evidence; one that cannot is "unknown", never zero.

const host = async (ferrets: FakeFerrets, requests = new Map<string, never[]>()) =>
  await testHost({
    plugins: [usage],
    fakes: {
      ferrets,
      conversation: conversationWithRequests(requests),
      logins: fakeLogins([sampleLogin('work')]),
      vault: new FakeVault(),
    },
  });

const tokensOf = async (h: Awaited<ReturnType<typeof host>>, ferret: FerretId) => {
  await h.runJob('usage-ingest');
  const answer = await h.request('GET', '/v1/usage/insights', { query: { q: 'sum by (token_data)', session: ferret } });
  return answer.json();
};

describe('M4 Usage reads a ferret’s turns through Ferrets', () => {
  test('a stopped ferret whose harness reports turns has its tokens counted (token_data known)', async () => {
    const ferrets = new FakeFerrets();
    const id = ferretId('writer');
    ferrets.add({ id, state: 'stopped', login: 'work' });
    const h = await host(ferrets, new Map([[id, [requestOf(1, 'm1', 1200, 300)] as never[]]]));
    const answer = JSON.stringify(await tokensOf(h, id));
    expect(answer).toContain('"known"');
    expect(answer).not.toContain('"unknown"');
    await h.stop();
  });

  test('a ferret Ferrets cannot read is unknown, never zero', async () => {
    const ferrets = new FakeFerrets();
    const id = ferretId('ghost');
    ferrets.add({ id, state: 'stopped', login: 'work' });
    const h = await host(ferrets);
    const answer = JSON.stringify(await tokensOf(h, id));
    expect(answer).toContain('"unknown"');
    await h.stop();
  });
});
