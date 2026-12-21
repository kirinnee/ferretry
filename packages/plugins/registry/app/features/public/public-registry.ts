/** Online-only guest reads. The signed bytes follow the ordinary registry verification and install path. */
import type { RelayCrypto } from '@ferretry/app';
import { z } from 'zod';
import {
  SharedRegistryItemSchema,
  SignedRegistryManifestSchema,
  SignedRegistryItemVersionsSchema,
  SHARED_REGISTRY_FILE_FORMAT,
  type SharedRegistryManifestEntry,
} from '../../../contract/wire/index.ts';
import type { GuestSubscription, GuestSubscriptionStore } from '../../lib/member-keys.ts';
import type { MemberClient } from '../../lib/member-client.ts';
import { verifySignedRegistryManifest, verifySignedRegistryItemVersions } from '../../lib/registry-signature.ts';
import type { Attempt, OpenedItemValue, SharedRegistryView } from '../shared/shared-controller.ts';
import { openRegistryFile } from '../registries/registry-install-model.ts';

export const PUBLIC_UNAVAILABLE = 'This registry is not available.';
export interface PublicRegistrySeed {
  readonly daemonId: string;
  readonly daemonUrl: string;
  readonly registryId: string;
}
const seedSchema = z.strictObject({
  daemonId: z.string().regex(/^fy_daemon_[A-Za-z0-9_-]{43}$/u),
  daemonUrl: z.url().refine(value => {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && url.username === '' && url.password === '' && url.hash === '';
  }),
  registryId: z.string().min(1).max(64),
});

/** Unknown and duplicate fields fail closed. A public link cannot carry a share or pairing credential. */
export function parsePublicFragment(fragment: string): PublicRegistrySeed {
  const [version, ...fields] = fragment.replace(/^#/u, '').split(';');
  if (version !== 'v1' || fields.length !== 3) throw new Error(PUBLIC_UNAVAILABLE);
  const parts = new Map<string, string>();
  for (const field of fields) {
    const equals = field.indexOf('=');
    const key = field.slice(0, equals);
    if (equals < 1 || parts.has(key) || !['url', 'fp', 'registry'].includes(key)) throw new Error(PUBLIC_UNAVAILABLE);
    parts.set(key, decodeURIComponent(field.slice(equals + 1)));
  }
  return seedSchema.parse({
    daemonUrl: parts.get('url'),
    daemonId: parts.get('fp'),
    registryId: parts.get('registry'),
  });
}

export interface PublicRegistryPorts {
  readonly crypto: RelayCrypto;
  readonly now: () => Date;
  readonly store: GuestSubscriptionStore;
  readonly openClient: (seed: PublicRegistrySeed) => Promise<MemberClient>;
}

const unavailable = <T>(): Attempt<T> => ({ kind: 'failed', problem: { kind: 'gone', sentence: PUBLIC_UNAVAILABLE } });
const root = (seed: PublicRegistrySeed): string => `/v1/shared/public/${encodeURIComponent(seed.registryId)}`;
const agrees = (seed: PublicRegistrySeed, view: SharedRegistryView): boolean =>
  view.manifest?.publisher === seed.daemonId &&
  view.manifest.registryId === seed.registryId &&
  view.manifest.visibility === 'public';

export class PublicRegistryController {
  constructor(private readonly ports: PublicRegistryPorts) {}

  list(): Promise<readonly GuestSubscription[]> {
    return this.ports.store.listGuests();
  }

  follow(seed: PublicRegistrySeed, view: SharedRegistryView): Promise<void> {
    if (!agrees(seed, view) || view.signed === undefined) throw new Error(PUBLIC_UNAVAILABLE);
    return this.ports.store.saveGuest({
      ...seed,
      kind: 'guest',
      ownLabel: view.name,
      followedAt: this.ports.now().toISOString(),
    });
  }

  forget(seed: PublicRegistrySeed): Promise<void> {
    return this.ports.store.forgetGuest(seed.daemonId, seed.registryId);
  }

  browse(seed: PublicRegistrySeed): Promise<Attempt<SharedRegistryView>> {
    return this.read(seed, async client => {
      const signed = await client.request(`${root(seed)}/manifest`, SignedRegistryManifestSchema);
      const verified = await verifySignedRegistryManifest(this.ports.crypto, signed);
      if (!verified.ok) throw new Error(PUBLIC_UNAVAILABLE);
      const manifest = verified.value;
      const view = {
        signed,
        manifest,
        registryId: manifest.registryId,
        name: manifest.name,
        revision: manifest.revision,
      };
      if (!agrees(seed, view) || manifest.items.some(item => item.kind === 'plugin'))
        throw new Error(PUBLIC_UNAVAILABLE);
      return view;
    });
  }

  openItem(
    seed: PublicRegistrySeed,
    view: SharedRegistryView,
    entry: SharedRegistryManifestEntry,
  ): Promise<Attempt<OpenedItemValue>> {
    return this.read(seed, async client => {
      const listed = view.manifest?.items.find(item => item.itemId === entry.itemId && item.version === entry.version);
      if (!agrees(seed, view) || view.signed === undefined || listed === undefined || listed.kind === 'plugin')
        throw new Error(PUBLIC_UNAVAILABLE);
      const item = await client.request(
        `${root(seed)}/items/${encodeURIComponent(listed.itemId)}/${listed.version}`,
        SharedRegistryItemSchema,
      );
      const checked = await openRegistryFile(
        JSON.stringify({
          format: SHARED_REGISTRY_FILE_FORMAT,
          version: 1,
          exportedAt: this.ports.now().toISOString(),
          signedManifest: view.signed,
          items: [item],
        }),
        this.ports.crypto,
      );
      if (!checked.ok || item.itemId !== listed.itemId || item.itemVersion !== listed.version || item.kind === 'plugin')
        throw new Error(PUBLIC_UNAVAILABLE);
      return { item, entry: listed, opened: checked.opened };
    });
  }

  versions(seed: PublicRegistrySeed, view: SharedRegistryView, itemId: string) {
    return this.read(seed, async client => {
      if (
        !agrees(seed, view) ||
        view.signed === undefined ||
        !view.manifest?.items.some(entry => entry.itemId === itemId && entry.kind !== 'plugin')
      )
        throw new Error(PUBLIC_UNAVAILABLE);
      const signed = await client.request(
        `${root(seed)}/items/${encodeURIComponent(itemId)}/versions`,
        SignedRegistryItemVersionsSchema,
      );
      const checked = await verifySignedRegistryItemVersions(this.ports.crypto, signed);
      if (
        !checked.ok ||
        signed.spki !== view.signed.spki ||
        signed.versions.publisher !== seed.daemonId ||
        signed.versions.registryId !== seed.registryId ||
        signed.versions.itemId !== itemId ||
        signed.versions.revision !== view.revision
      )
        throw new Error(PUBLIC_UNAVAILABLE);
      return signed;
    });
  }

  private async read<T>(seed: PublicRegistrySeed, action: (client: MemberClient) => Promise<T>): Promise<Attempt<T>> {
    let client: MemberClient | undefined;
    try {
      seedSchema.parse({ daemonId: seed.daemonId, daemonUrl: seed.daemonUrl, registryId: seed.registryId });
      client = await this.ports.openClient(seed);
      return { kind: 'ok', value: await action(client) };
    } catch {
      return unavailable();
    } finally {
      client?.close();
    }
  }
}
