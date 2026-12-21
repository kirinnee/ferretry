/** Real browser IndexedDB and registry controller; the publisher is switched off after one opened item. */
import { createRoot } from 'react-dom/client';
import type { z } from 'zod';
import { SharedRegistryFileSchema, type SignedRegistryManifest } from '../../../../contract/wire/index.ts';
import { SharedController } from '../../../../app/features/shared/shared-controller.ts';
import { SharedWithMe } from '../../../../app/features/shared/shared-with-me.tsx';
import { AddSkillsPage } from '../../../../app/features/add-skills/add-skills-page.tsx';
import { IndexedDbMemberKeyStore } from '../../../../app/lib/member-keys.ts';
import { MemberRefusedError, MemberUnreachableError, type MemberClient } from '../../../../app/lib/member-client.ts';
import { SavedCopies } from '../../../../app/lib/saved-copies.ts';
import { IndexedDbSavedCopyDatabase } from '../../../../app/lib/saved-copy-db.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { readPlace } from '../../../../app/lib/add-skills-address.ts';
import { testSubscription, testMemberKeys } from '../../../unit/app/support/member-keys.ts';
import { crypto } from '../../../unit/app/support/registry-files.ts';
import { fakeClient } from '../../../unit/app/support/registry-client.ts';

const params = new URLSearchParams(location.search);
const html = document.documentElement;
html.dataset.style = 'studio';
html.dataset.palette = 'studio';
html.dataset.mode = params.get('mode') ?? 'light';
html.dataset.theme = `studio-${html.dataset.mode}`;
const seed = (await (await fetch('/seed')).json()) as { file: unknown; newer: SignedRegistryManifest };
const file = SharedRegistryFileSchema.parse(seed.file);
const manifest = file.signedManifest.manifest;
const keys = new IndexedDbMemberKeyStore();
const existing = await keys.load(manifest.publisher);
const sub =
  existing ?? (await testSubscription(manifest.publisher, { ownLabel: 'kirin-box', daemonName: 'kirin-box' }));
if (existing === undefined) await keys.save(sub);
const checkedAt = new Date(Date.now() - 3 * 60 * 60 * 1000);
const saved = new SavedCopies(new IndexedDbSavedCopyDatabase(), crypto, () => checkedAt);
let online = params.get('warm') !== '0';
let refused = false;
const member: MemberClient = {
  async request<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    if (refused) throw new MemberRefusedError(true);
    if (!online) throw new MemberUnreachableError(1);
    if (path.endsWith('/me'))
      return schema.parse({
        memberId: sub.memberId,
        keyId: sub.keyId,
        label: sub.memberLabel,
        daemonId: sub.daemonId,
        daemonName: sub.daemonName,
        registries: [{ registryId: manifest.registryId, name: manifest.name, revision: manifest.revision }],
        carriers: [],
        unlockExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        passkeys: 1,
      });
    if (path.endsWith('/manifest')) return schema.parse(file.signedManifest);
    return schema.parse(file.items.find(item => path.includes(item.itemId)));
  },
  close: () => undefined,
};
const members = new SharedController({
  keys,
  savedCopies: saved,
  mint: testMemberKeys,
  join: async () => ({ kind: 'unreachable', maybeSpentUnheard: false, tried: 0 }),
  openClient: async () => member,
  credentials: navigator.credentials,
  origin: location.origin,
  crypto,
  now: () => checkedAt,
  clientName: () => 'Test phone',
});
if (online) {
  const attempt = await members.browse(sub);
  const view = attempt.kind === 'ok' ? attempt.value.registries[0] : undefined;
  const entry = manifest.items[0];
  if (view === undefined || entry === undefined) throw new Error('test publisher did not answer');
  await members.openItem(sub, view, entry);
  members.closeItem(sub.daemonId, manifest.registryId, entry.itemId);
}
online = false;
const own = fakeClient({
  'GET /v1/registry-installs': () => ({ installs: [] }),
  'GET /v1/secrets': () => ({ v: 1, health: 'ready', secrets: [], references: [] }),
  'POST /v1/registry-installs/project/preview': async body => {
    const response = await fetch('/preview', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    });
    if (!response.ok) throw new Error('the installing machine refused the signed copy');
    return await response.json();
  },
});
const connection = daemonConnection({ daemonId: 'saved-copy-install-target' });
const host = {
  createClient: own.factory,
  crypto,
  projects: [{ name: 'app', path: '/work/app' }],
  runtimes: [{ runtime: 'box', profiles: ['default'], harness: 'claude-code' }],
};
const controls = {
  revoke: async () => {
    refused = true;
    await members.browse(sub);
  },
  save: async (revision: number) =>
    await saved.remember(sub.daemonId, revision === 1 ? file.signedManifest : seed.newer),
  list: async () => await saved.list(sub.daemonId),
};
Object.assign(window, { __savedCopies: controls });
const root = document.getElementById('root');
if (root === null) throw new Error('missing scene root');
createRoot(root).render(
  <main className="mx-auto min-h-screen w-full max-w-[920px] px-4 py-5">
    {params.get('surface') === 'skills' ? (
      <AddSkillsPage
        connection={connection}
        machineName="My laptop"
        ferret="fake-ferret"
        place={readPlace('?folder=/work/app&harness=claude-code')}
        members={members}
        onBack={() => undefined}
        onSubscribe={() => undefined}
        install={host}
        runtimes={[{ id: 'box', wrapper: 'box', profile: 'default', harness: 'claude-code' }]}
      />
    ) : (
      <SharedWithMe members={members} machines={[{ connection, name: 'My laptop' }]} installHost={host} />
    )}
  </main>,
);
