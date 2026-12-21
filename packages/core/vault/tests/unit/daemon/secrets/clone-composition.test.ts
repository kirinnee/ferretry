import { afterEach, describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import type { Clock } from '@ferretry/kernel/contract';
import { owner, standInAdmission, type TestHost, testHost } from '@ferretry/kernel/testing';
import { toBase64Url, WebCryptoCloneCrypto } from '@ferretry/std/sealing';
import { CloneableSecretNameSchema, type SecretImportOffer } from '../../../../contract/index.ts';
import vault from '../../../../daemon/index.ts';
import { SecretCloneError, SecretExportService } from '../../../../daemon/lib/secrets/clone.ts';
import { SecretDirectory, SecretVault } from '../../../../daemon/lib/secrets/vault.ts';
import { cloneIdentity, FakeSecretCipher, MemorySecretDocuments } from '../support.ts';

/**
 * THE COMPOSED VAULT SIGNS ITS OWN OFFERS (W4-4b0). The machine's identity key lives in the kernel; the Vault asks it to sign an
 * import offer's fields (`kernel.signer.signSecretOffer`) and reads the daemon id (`kernel.identity`). Before this, a real daemon
 * answered `POST /v1/secrets/imports` with 503 `identity_unavailable`, so no machine could take a copy at all.
 */

const crypto_ = new WebCryptoCloneCrypto();
const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

async function composed() {
  const host = await testHost({
    plugins: [vault],
    fakes: { asks: new StubAsksV2Store().view('vault'), gate: new FakeGate() },
    gate: standInAdmission(() => owner()),
  });
  hosts.push(host);
  return host;
}

async function offerFrom(
  host: TestHost,
  sourceDaemonId: string,
  names: readonly string[] = ['API_KEY'],
): Promise<SecretImportOffer> {
  const opened = await host.request('POST', '/v1/secrets/imports', { body: { sourceDaemonId, names } });
  expect(opened.status).toBe(201);
  return opened.json<SecretImportOffer>();
}

/** A SOURCE machine with its own key pair, which must verify the composed host's offer by its own checks. */
async function stranger(clock: Clock) {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as unknown as CryptoKeyPair;
  const der = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  const base64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  const identity = await crypto_.importDaemonIdentity(
    ['-----BEGIN PRIVATE KEY-----', ...(base64.match(/.{1,64}/gu) ?? []), '-----END PRIVATE KEY-----', ''].join('\n'),
  );
  const documents = new MemorySecretDocuments();
  const cipher = new FakeSecretCipher();
  const directory = new SecretDirectory(documents, cipher, clock);
  const exports = new SecretExportService({
    crypto: crypto_,
    identity: cloneIdentity(crypto_, identity),
    vault: new SecretVault(documents, cipher),
    directory,
    clock,
  });
  return {
    exports,
    daemonId: identity.daemonId,
    put: async (name: string, value: string) => await directory.put(name, value),
  };
}

describe('the composed Vault opens an import on a real daemon', () => {
  test('answers a signed offer from the kernel identity instead of 503', async () => {
    const host = await composed();
    const { daemonId } = await stranger(host.clock);

    const offer = await offerFrom(host, daemonId);

    expect(offer.daemonId).toBe(host.identity.daemonId);
    expect(offer.importId).toMatch(/^fy_secret_import_/u);
    expect(offer).toMatchObject({ sourceDaemonId: daemonId, scope: 'machine', names: ['API_KEY'] });
  });

  test('the offer verifies on another machine, and a tampered or unsigned one is still refused', async () => {
    const host = await composed();
    const { exports, put, daemonId } = await stranger(host.clock);
    const offer = await offerFrom(host, daemonId);
    await put('API_KEY', 'sk-live-0123456789');
    const names = [CloneableSecretNameSchema.parse('API_KEY')];
    const refusal = async (candidate: SecretImportOffer): Promise<string> =>
      await exports.seal(candidate.importId, { offer: candidate, names }).then(
        () => 'sealed',
        (error: unknown) => (error instanceof SecretCloneError ? error.refusal : 'other'),
      );

    expect(await refusal(offer)).toBe('sealed');
    expect(await refusal({ ...offer, publicKey: toBase64Url(new Uint8Array(32).fill(7)) })).toBe('offer_invalid');
    expect(
      await refusal({ ...offer, expiresAt: new Date(Date.parse(offer.expiresAt) + 1_000).toISOString() as never }),
    ).toBe('offer_invalid');
    expect(await refusal({ ...offer, signature: toBase64Url(new Uint8Array(64)) })).toBe('offer_invalid');
  });

  test('the kernel signs the source and the names: the offer is no good for another selection or another source', async () => {
    const host = await composed();
    const { exports, put, daemonId } = await stranger(host.clock);
    const { exports: elsewhere, put: putElsewhere } = await stranger(host.clock);
    await put('API_KEY', 'sk-live-0123456789');
    await put('DB_PASSWORD', 'correct-horse-battery');
    await putElsewhere('API_KEY', 'sk-live-0123456789');
    const offer = await offerFrom(host, daemonId);
    const refusal = async (service: typeof exports, candidate: SecretImportOffer, picked: string[]): Promise<string> =>
      await service
        .seal(candidate.importId, {
          offer: candidate,
          names: picked.map(name => CloneableSecretNameSchema.parse(name)),
        })
        .then(
          () => 'sealed',
          (error: unknown) => (error instanceof SecretCloneError ? error.refusal : 'other'),
        );

    expect(await refusal(exports, offer, ['DB_PASSWORD'])).toBe('offer_invalid');
    expect(await refusal(exports, { ...offer, names: ['DB_PASSWORD'] as never }, ['DB_PASSWORD'])).toBe(
      'offer_invalid',
    );
    expect(await refusal(elsewhere, offer, ['API_KEY'])).toBe('offer_invalid');
    expect(await refusal(exports, offer, ['API_KEY'])).toBe('sealed');
    expect(await refusal(exports, offer, ['API_KEY'])).toBe('import_spent');
  });
});
