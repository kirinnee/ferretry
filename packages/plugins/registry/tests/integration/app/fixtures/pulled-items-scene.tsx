/**
 * Pulled items, drawn for pictures: a withdrawn item on your own copy, a publisher's card with Remove everything and Block, a
 * registry that stopped answering. Everything is in memory: one publisher, three installs, a machine that answers from a script.
 */
import { createRoot } from 'react-dom/client';
import { SharedWithMe } from '../../../../app/features/shared/shared-with-me.tsx';
import { RegistryItemRow } from '../../../../app/features/registries/registry-item-row.tsx';
import { useRegistryRows } from '../../../../app/features/registries/registry-row-tools.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../../../unit/app/support/registry-client.ts';
import { fakeMembers, okAttempt, sharedItemFixture } from '../../../unit/app/support/shared-screens.ts';
import { testSubscription } from '../../../unit/app/support/member-keys.ts';
import { installRecord } from '../../../unit/app/support/registry-views.ts';

const params = new URLSearchParams(location.search);
const html = document.documentElement;
html.dataset.style = 'studio';
html.dataset.palette = 'studio';
html.dataset.mode = params.get('mode') ?? 'light';
html.dataset.theme = `studio-${html.dataset.mode}`;
const scene = params.get('scene') ?? 'card';

const shared = await sharedItemFixture();
const manifest = shared.view.manifest;
if (manifest === undefined) throw new Error('no manifest');
const publisher = shared.identity.daemonId;
const sub = await testSubscription(publisher, { ownLabel: 'kirin-box', daemonName: 'kirin-box' });
const target = { scope: 'runtime', runtime: 'box', profile: 'default' } as const;
const GONE = `itm_${'w'.repeat(22)}`;
const record = (name: string, kind: 'skill' | 'mcp', n: number, itemId: string, withdrawn = false, code = false) => {
  const base = installRecord(kind, name);
  return {
    ...base,
    installId: `cin_${String(n).padStart(22, 'a')}`,
    target,
    destination: 'runtime box, profile default',
    provenance: { ...base.provenance, publisher, registryId: manifest.registryId, itemId },
    ...(withdrawn ? { withdrawn: true as const } : {}),
    ...(code ? { codePlugin: true as const } : {}),
  };
};
let installs = [
  record('pdf-merge', 'skill', 1, GONE, true, scene === 'row-parked'),
  record('acme-search', 'mcp', 2, shared.mcp.itemId),
  record('notes-helper', 'skill', 3, shared.skill.itemId),
];
let blocked: { publisher: string; name: string; at: string }[] =
  scene === 'blocked' ? [{ publisher, name: 'kirin-box', at: '2026-12-21T09:00:00.000Z' }] : [];
const removed = (installId: string) => {
  const hit = installs.find(install => install.installId === installId);
  if (hit === undefined) throw new Error('gone');
  installs = installs.filter(install => install !== hit);
  return {
    installId,
    provenance: hit.provenance,
    destination: hit.destination,
    ...(hit.provenance.name === 'acme-search' ? { notes: ['acme.json was edited, so it was left where it is.'] } : {}),
  };
};
const machine = fakeClient({
  'GET /v1/registry-installs': () => ({ installs }),
  'GET /v1/registry-pulls': () => ({ blocked }),
  'POST /v1/registry-pulls/withdrawn': () => ({ withdrawn: [], parked: 0, incomplete: 0 }),
  'POST /v1/registry-pulls/blocked': (body: unknown) => {
    blocked = [{ ...(body as { publisher: string; name: string }), at: '2026-12-21T10:00:00.000Z' }];
    return { blocked, changed: 1 };
  },
  ...Object.fromEntries(
    Array.from({ length: 3 }, (_, index) => [
      `DELETE /v1/registry-installs/runtime/cin_${String(index + 1).padStart(22, 'a')}`,
      () => removed(`cin_${String(index + 1).padStart(22, 'a')}`),
    ]),
  ),
});
const connection = daemonConnection({ daemonId: 'laptop' });
const boxConnection = daemonConnection({ daemonId: 'box' });
/** A second paired machine: it holds nothing, and in `partial` it will not take a block, in `unchecked` it cannot be read, in `incomplete` it takes the block but cannot stop every plugin. */
const boxBlocked: { publisher: string; name: string; at: string }[] = [];
const box = fakeClient({
  'GET /v1/registry-installs': () => {
    if (scene === 'unchecked') throw new Error('Box did not answer.');
    return { installs: [] };
  },
  'GET /v1/registry-pulls': () => ({ blocked: boxBlocked }),
  'POST /v1/registry-pulls/blocked': (body: unknown) => {
    // `incomplete`: Box took the block, but two of its code plugins could not be stopped.
    if (scene !== 'incomplete') throw new Error('Box did not answer.');
    boxBlocked.push({ ...(body as { publisher: string; name: string }), at: '2026-12-21T10:00:00.000Z' });
    return { blocked: boxBlocked, changed: 1, incomplete: 2 };
  },
});
const twoMachines = scene === 'partial' || scene === 'unchecked' || scene === 'incomplete';
const createClient = async (target: { daemonId: string }) => (target.daemonId === 'box' ? box.client : machine.client);
const withdrawnView = {
  ...shared.view,
  manifest: { ...manifest, withdrawn: [{ itemId: GONE, at: '2026-12-20T10:00:00.000Z' }] },
};
const offlineView = {
  ...shared.view,
  offline: true,
  saved: {
    signed: shared.opened.file.signedManifest,
    size: 2048,
    itemIds: [shared.skill.itemId],
    checkedAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
    savedAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
  },
};
const members = fakeMembers({
  list: async () => [sub],
  browse: async () => okAttempt({ ...shared.browse, registries: [scene === 'stopped' ? offlineView : withdrawnView] }),
}).members;

function RowScene() {
  const host = { connection, createClient: machine.factory };
  const read = useRegistryRows(host);
  return (
    <section className="kt-panel flex flex-col gap-xs p-panel">
      <RegistryItemRow
        host={host}
        read={read}
        kind="skill"
        itemName="pdf-merge"
        label="/pdf-merge"
        source={{ kind: 'skill', skill: '/home/k/.claude/skills/pdf-merge/SKILL.md' }}
        scope={{ label: 'User', title: 'A skill of yours', tone: 'muted' }}
        description="Merge several PDFs into one"
      />
    </section>
  );
}

const root = document.getElementById('root');
if (root === null) throw new Error('missing scene root');
createRoot(root).render(
  <main className="mx-auto min-h-screen w-full max-w-[920px] px-4 py-5">
    {scene === 'row' || scene === 'row-parked' ? (
      <RowScene />
    ) : (
      <SharedWithMe
        members={members}
        machines={
          twoMachines
            ? [
                { connection, name: 'My laptop' },
                { connection: boxConnection, name: 'Box' },
              ]
            : [{ connection, name: 'My laptop' }]
        }
        installHost={{ createClient: createClient as never }}
      />
    )}
  </main>,
);
