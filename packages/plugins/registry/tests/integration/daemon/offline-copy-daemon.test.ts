/**
 * An offline copy through the REAL daemon: the machine re-checks a copy a phone sends as bytes, and the phone never
 * offers a copy of a registry it left. The signed file comes from the real daemon's own export; nothing here trusts
 * what a copy says about itself.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { WebCryptoRelayCrypto } from '@ferretry/app';
import {
  type SharedRegistryFile,
  SharedRegistryFileSchema,
  type SharedRegistryItem,
} from '../../../contract/wire/index.ts';
import { SavedCopies } from '../../../app/lib/saved-copies.ts';
import { MemorySavedCopyDatabase } from '../../unit/app/support/saved-copies.ts';
import { makeRegistry, mcpServer, type RegistryFixture, registriesFixture } from '../../support/daemon-host.ts';

let fixtures: RegistryFixture[] = [];
afterEach(async () => {
  for (const fx of fixtures) await fx.host.stop();
  fixtures = [];
});

const TARGET = { scope: 'runtime', runtime: 'claude-work', profile: 'work' } as const;
const crypto = new WebCryptoRelayCrypto();

/** A registry of the real daemon holding one server, exported as the signed file a phone would have saved. */
async function exported(): Promise<{ fx: RegistryFixture; file: SharedRegistryFile; item: SharedRegistryItem }> {
  const fx = await registriesFixture({
    mcp: [mcpServer('pdf-tools')],
    runtimes: [{ id: 'claude-work', name: 'Claude work', profile: 'work', harness: 'claude-code' }],
  });
  fixtures.push(fx);
  const registry = await makeRegistry(fx);
  const source = { kind: 'mcp', mcp: 'pdf-tools' };
  const preview = await fx.host.request('POST', `/v1/registries/${registry}/items/preview`, { body: { source } });
  const added = await fx.host.request('POST', `/v1/registries/${registry}/items`, {
    body: { source, digest: preview.json<{ digest: string }>().digest },
  });
  if (added.status !== 201) throw new Error(`add ${added.status} ${added.body}`);
  const out = await fx.host.request('POST', `/v1/registries/${registry}/export`, { body: {} });
  if (out.status !== 200) throw new Error(`export ${out.status} ${out.body}`);
  const file = SharedRegistryFileSchema.parse(out.json());
  const item = file.items[0];
  if (item === undefined) throw new Error('the export holds no item');
  return { fx, file, item };
}

const review = async (fx: RegistryFixture, body: unknown) =>
  await fx.host.request('POST', '/v1/registry-installs/runtime/preview', { body });

describe('a copy a phone sends is only bytes: the machine checks it itself', () => {
  it('should accept the copy as saved, and refuse one whose item, list or publisher no longer match', async () => {
    // Arrange
    const { fx, file, item } = await exported();
    const good = { signedManifest: file.signedManifest, item, target: TARGET };
    // Act
    const accepted = await review(fx, good);
    const damaged = await review(fx, {
      ...good,
      item: { ...item, name: `${item.name}-changed`, summary: 'changed after it was saved' },
    });
    const resigned = await review(fx, {
      ...good,
      signedManifest: {
        ...file.signedManifest,
        manifest: { ...file.signedManifest.manifest, revision: file.signedManifest.manifest.revision + 1 },
      },
    });
    const otherPublisher = await review(fx, {
      ...good,
      signedManifest: {
        ...file.signedManifest,
        manifest: {
          ...file.signedManifest.manifest,
          publisher: `${file.signedManifest.manifest.publisher.slice(0, -1)}${file.signedManifest.manifest.publisher.endsWith('a') ? 'b' : 'a'}`,
        },
      },
    });
    // Assert
    expect(accepted.status, accepted.body).toBe(200);
    expect([damaged.status, damaged.json<{ code: string }>().code]).toEqual([422, 'registry_item_mismatch']);
    expect([resigned.status, resigned.json<{ code: string }>().code]).toEqual([422, 'registry_signature_invalid']);
    expect([otherPublisher.status, otherPublisher.json<{ code: string }>().code]).toEqual([
      422,
      'registry_signature_invalid',
    ]);
  });
});

describe('a registry that was left', () => {
  it('should never be offered from this phone again, though its copy was saved from the real daemon', async () => {
    // Arrange
    const { fx, file, item } = await exported();
    const phone = new SavedCopies(new MemorySavedCopyDatabase(), crypto, () => new Date());
    const publisher = file.signedManifest.manifest.publisher;
    const registryId = file.signedManifest.manifest.registryId;
    expect((await phone.remember(publisher, file.signedManifest, item)).kind).toBe('saved');
    expect((await phone.list(publisher)).value).toHaveLength(1);
    expect((await phone.item(publisher, registryId, item.itemId)).value?.item.itemId).toBe(item.itemId);
    // Act: leaving removes the registry's copies
    await phone.remove(publisher, registryId);
    // Assert
    expect((await phone.list(publisher)).value).toEqual([]);
    expect((await phone.item(publisher, registryId, item.itemId)).value).toBeUndefined();
    expect(fx.daemonId).toBe(publisher);
  });
});
