/** Real public registry screens and guest storage. Only the publisher and paired machine are fake ports. */
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { WebCryptoRelayCrypto } from '@ferretry/app';
import type { z } from 'zod';
import { SharedRegistryFileSchema } from '../../../../contract/wire/index.ts';
import { PublicRegistryController, PUBLIC_UNAVAILABLE } from '../../../../app/features/public/public-registry.ts';
import { PublicRegistryPage, PublicSubscriptions } from '../../../../app/features/public/public-page.tsx';
import { RegistrySurface } from '../../../../app/features/registries/registries-surface.tsx';
import { PublicRegistrySheet } from '../../../../app/features/public/public-sheet.tsx';
import { IndexedDbMemberKeyStore } from '../../../../app/lib/member-keys.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../../../unit/app/support/registry-client.ts';
import { ownedRegistry } from '../../../unit/app/support/registry-views.ts';

const params = new URLSearchParams(location.search);
const mode = params.get('mode') === 'dark' ? 'dark' : 'light';
Object.assign(document.documentElement.dataset, { style: 'studio', palette: 'studio', mode, theme: `studio-${mode}` });
const file = SharedRegistryFileSchema.parse(
  await (await fetch(`/seed?empty=${params.get('state') === 'empty' ? '1' : '0'}`)).json(),
);
const manifest = file.signedManifest.manifest;
const seed = {
  daemonId: manifest.publisher,
  daemonUrl: 'https://publisher.example.test',
  registryId: manifest.registryId,
};
const fragment = `#v1;url=${encodeURIComponent(seed.daemonUrl)};fp=${seed.daemonId};registry=${seed.registryId}`;
const store = new IndexedDbMemberKeyStore();
const guests = new PublicRegistryController({
  crypto: new WebCryptoRelayCrypto(),
  now: () => new Date(),
  store: {
    listGuests: () => store.listGuests(),
    forgetGuest: (daemon, registry) =>
      params.get('state') === 'forget-failed'
        ? Promise.reject(new Error('not removed'))
        : store.forgetGuest(daemon, registry),
    saveGuest: sub =>
      params.get('state') === 'follow-failed' ? Promise.reject(new Error('not saved')) : store.saveGuest(sub),
  },
  openClient: async () => ({
    async request<T>(path: string, schema: z.ZodType<T>) {
      if (params.get('state') === 'loading') return await new Promise<T>(() => {});
      if (
        params.get('state') === 'unavailable' ||
        (params.get('state') === 'item-failed' && !path.endsWith('/manifest'))
      )
        throw new Error(PUBLIC_UNAVAILABLE);
      return schema.parse(
        path.endsWith('/manifest') ? file.signedManifest : file.items.find(item => path.includes(item.itemId)),
      );
    },
    close: () => {},
  }),
});
let registry = ownedRegistry({
  visibility: ['public', 'stop-failed'].includes(params.get('state') ?? '') ? 'public' : 'members',
});
const client = fakeClient({
  'GET /v1/registries': () => ({ registries: [registry] }),
  'GET /v1/registries?sourceState=1': () => ({ registries: [registry] }),
  'GET /v1/registry-links': () => ({ links: [] }),
  [`PUT /v1/registries/${registry.id}/visibility`]: body => {
    if (params.get('state') === 'publish-failed') throw new Error('Use your passkey to make this registry public.');
    if (params.get('state') === 'stop-failed') throw new Error('Public sharing could not be stopped. Try again.');
    registry = { ...registry, visibility: (body as { visibility: 'members' | 'public' }).visibility };
    return registry;
  },
  [`GET /v1/registries/${registry.id}/public-link`]: () => ({
    link:
      params.get('state') === 'qr-failed'
        ? `https://app.example.test/registry#${'r'.repeat(1000)}`
        : `https://app.example.test/registry${fragment}`,
    notice:
      'If this link uses the relay, the relay sees this machine’s fingerprint, the person’s IP address, when they connect and how much is sent. It can tell someone opened the link. It cannot read the registry or its items.',
  }),
});
function Scene() {
  const [closed, setClosed] = useState(false);
  const connection = daemonConnection({ daemonId: 'alpha', daemonName: 'Studio' });
  if (params.get('screen') === 'owner')
    return (
      <main className="mx-auto max-w-[680px] p-4">
        <RegistrySurface connection={connection} createClient={client.factory} />
      </main>
    );
  if (params.get('screen') === 'sheet')
    return closed ? (
      <p>Closed</p>
    ) : (
      <PublicRegistrySheet
        registry={registry}
        connection={connection}
        createClient={client.factory}
        onClose={() => setClosed(true)}
        copyText={async () => {
          if (params.get('state') === 'copy-failed') throw new Error('clipboard unavailable');
        }}
      />
    );
  if (params.get('screen') === 'subscriptions')
    return (
      <main className="mx-auto max-w-[680px] p-4">
        <h1>Subscriptions</h1>
        <PublicSubscriptions registries={guests} machines={[]} />
      </main>
    );
  return <PublicRegistryPage fragment={fragment} registries={guests} machines={[]} />;
}
const root = document.getElementById('root');
if (root === null) throw new Error('missing scene root');
createRoot(root).render(<Scene />);
