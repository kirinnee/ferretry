/**
 * The browser entry for SHARING MODE: the REAL share sheet, people list and "publisher ended your access" card over a fake machine.
 *
 *   ?view=sheet | people | ended     ?theme=<family>-<mode>
 *
 * The code and link are the fixed fake ones of the test support: they are not a credential of anything.
 */
import { createRoot } from 'react-dom/client';
import { RegistryMembersPanel } from '../../../../app/features/registries/registry-members.tsx';
import { ShareSheet } from '../../../../app/features/registries/share-sheet.tsx';
import { AccessRefused } from '../../../../app/features/shared/access-refused.tsx';
import { EndedAccessInstalls } from '../../../../app/features/shared/ended-access-installs.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import type { RegistryClient } from '../../../../app/lib/registry-client.ts';
import {
  mintResponse,
  MEMBER_A,
  MEMBER_B,
  memberView,
  SHARE_1,
  SHARE_2,
  shareView,
} from '../../../unit/app/support/registry-sharing.ts';
import { installRecord, ownedRegistry } from '../../../unit/app/support/registry-views.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'sheet';
const connection = daemonConnection({ daemonId: 'alpha' });
const NOW = Date.parse('2026-10-31T09:00:00.000Z');

const workshop = shareView({
  shareId: SHARE_1,
  memberId: `mbr_${'w'.repeat(22)}`,
  memberLabel: 'workshop',
  uses: { kind: 'multi', cap: 30 },
  expiresAt: '2026-11-07T09:00:00.000Z',
  usedBy: [
    { clientName: 'Firefox on a Mac', keyId: `mk_${'1'.repeat(22)}`, at: '2026-10-31T08:10:00.000Z' },
    { clientName: 'Safari on an iPhone', keyId: `mk_${'2'.repeat(22)}`, at: '2026-10-31T08:40:00.000Z' },
  ],
});
const course = shareView({
  shareId: SHARE_2,
  memberId: `mbr_${'c'.repeat(22)}`,
  memberLabel: 'course',
  uses: { kind: 'multi' },
  expiresAt: '2026-11-30T09:00:00.000Z',
});
const members = [
  memberView({ memberId: MEMBER_A, label: 'workshop 1', viaShareId: SHARE_1, keys: [memberView().keys[0]] }),
  memberView({ memberId: MEMBER_B, label: 'workshop 2', viaShareId: SHARE_1, keys: [memberView().keys[0]] }),
  memberView({ memberId: `mbr_${'s'.repeat(22)}`, label: 'Sam', keys: [memberView().keys[0]] }),
];

const client = {
  request: async (path: string, _schema: unknown, init?: { method?: string }) => {
    if (path === '/v1/registry-members' && init?.method === undefined) return { members };
    if (path === '/v1/registry-shares' && init?.method === 'POST')
      return mintResponse({
        share: shareView({ uses: { kind: 'multi', cap: 25 }, expiresAt: undefined, memberLabel: 'workshop' }),
      });
    if (path === '/v1/registry-shares') return { shares: [workshop, course] };
    return {};
  },
} as unknown as RegistryClient;

const machine = { connection, name: 'Studio laptop' };
const copy = (name: string) => ({
  registryId: 'cat_x',
  name,
  version: 2,
  install: installRecord('skill', name),
  machine,
});

const root = document.getElementById('root') as HTMLElement;
createRoot(root).render(
  <div className="mx-auto max-w-2xl p-panel">
    {view === 'people' ? (
      <RegistryMembersPanel
        connection={connection}
        createClient={async () => client}
        registries={[ownedRegistry()]}
        now={() => NOW}
        timeZone="UTC"
      />
    ) : view === 'ended' ? (
      <div className="flex min-w-0 flex-col gap-sm">
        <AccessRefused
          label="Kirin's skills"
          level={2}
          onTryAgain={async () => ({ kind: 'refused' }) as never}
          onForget={async () => undefined}
        />
        <EndedAccessInstalls copies={[copy('pdf-tools'), copy('notes-helper')]} onRemoved={() => undefined} />
      </div>
    ) : (
      <ShareSheet
        connection={connection}
        createClient={async () => client}
        registry={ownedRegistry()}
        now={() => NOW}
        copyText={async () => undefined}
        onClose={() => undefined}
      />
    )}
  </div>,
);
