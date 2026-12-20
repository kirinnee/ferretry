/**
 * A `store: host` Claude login through the COMPOSED Logins plugin (`GET /v1/logins`): the person's own Claude file is read
 * through the kernel's `harnessFile` (testing host: the same pin the real roots port applies), so a dead file reads
 * "Signed out", a recovered one reads Ready again, and a file or a home the status cannot use never fails the list.
 * Every token below is fake.
 */
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { expect, test } from 'bun:test';
import { testHost } from '@ferretry/kernel/testing';
import { LoginListSchema } from '../../../contract/index.ts';
import { CREDENTIAL_LIST_FRESH_MS } from '../../../daemon/lib/credentials/credentials-service.ts';
import daemon from '../../../daemon/index.ts';
import { emptyVault } from '../../support/fake-vault.ts';

const HOME = '/home/owner';
const FILE = `${HOME}/.claude/.credentials.json`;
const DEAD = JSON.stringify({
  claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0, loginEnded: 'time_limit' },
});
const LIVE = JSON.stringify({
  claudeAiOauth: { accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt: 4_102_444_800_000 },
});

async function rig(files: Record<string, string>, ownerHome = HOME) {
  const host = await testHost({
    plugins: [daemon],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    config: { logins: { terminal: { harness: 'claude-code', store: 'host' } } },
    ownerHome,
    harnessFiles: files,
    fetch: async () => {
      throw new Error('offline');
    },
  });
  await host.settle();
  const row = async () => {
    await host.clock.advance(CREDENTIAL_LIST_FRESH_MS + 1);
    const response = await host.request('GET', '/v1/logins');
    expect(response.status).toBe(200);
    return LoginListSchema.parse(response.json()).logins.find(login => login.id === 'terminal');
  };
  return { host, row };
}

test('a dead host file reads Signed out, and the same login reads Ready once the file recovers', async () => {
  const files: Record<string, string> = { [FILE]: DEAD };
  const { host, row } = await rig(files);
  try {
    expect((await row())?.status).toMatchObject({ word: 'needs_sign_in', label: 'Signed out — sign in again' });
    files[FILE] = LIVE;
    expect((await row())?.status).toMatchObject({ word: 'ready', label: 'Ready', reason: 'host_terminal' });
  } finally {
    await host.stop();
  }
});

test('an expiry the wire cannot represent never fails the list: the login keeps the host answer', async () => {
  for (const expiresAt of [1e20, 253_402_300_800_000, -5, -1e20]) {
    const files = {
      [FILE]: JSON.stringify({ claudeAiOauth: { accessToken: 'fake-access', refreshToken: '', expiresAt } }),
    };
    const { host, row } = await rig(files);
    try {
      expect((await row())?.status).toMatchObject({ word: 'ready', reason: 'host_terminal' });
    } finally {
      await host.stop();
    }
  }
});

test('an unknown home (the kernel names / for none) opens nothing: a dead file there condemns nothing', async () => {
  const { host, row } = await rig({ '/.claude/.credentials.json': DEAD }, '/');
  try {
    expect((await row())?.status).toMatchObject({ word: 'ready', reason: 'host_terminal' });
  } finally {
    await host.stop();
  }
});

test('a file at another home of that name is never read', async () => {
  const { host, row } = await rig({ '/home/other/.claude/.credentials.json': DEAD });
  try {
    expect((await row())?.status).toMatchObject({ word: 'ready', reason: 'host_terminal' });
  } finally {
    await host.stop();
  }
});
