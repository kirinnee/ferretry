/**
 * The browser entry for Settings › Devices › Linked hosts over FAKE data (no daemon): the REAL `LinkedHostsSection` with three
 * hosts (one paired a while ago and linked since, one never linked, the host on this machine with a long name).
 *
 *   ?theme=<family>-<mode>&empty=1  (no host) | &failed=1  (the list cannot be read)
 */
import { createRoot } from 'react-dom/client';
import { LinkedHostsSection } from '../../../../app/features/settings/linked-hosts-settings.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const hosts = params.has('empty')
  ? []
  : [
      {
        id: 'host-a',
        name: 'build box',
        pairedAt: '2026-12-10T17:00:00.000Z',
        lastLinkedAt: '2026-12-19T07:30:00.000Z',
        local: false,
      },
      {
        id: 'host-b',
        name: 'ci-runner-eu-west-1.internal.example.test (the long name a person never typed)',
        pairedAt: '2026-12-18T09:00:00.000Z',
        local: false,
      },
      {
        id: 'host-c',
        name: 'This computer',
        pairedAt: '2026-12-01T08:00:00.000Z',
        lastLinkedAt: '2026-12-19T08:00:00.000Z',
        local: true,
      },
    ];

const client = {
  request: async (_path: string, _schema: unknown, init?: { method?: string }) => {
    if (params.has('failed')) throw new Error('offline');
    return init?.method === 'DELETE' ? {} : { hosts };
  },
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-scroll="" style={{ height: '100dvh', overflowY: 'auto' }} data-scene-ready="">
      <div className="mx-auto max-w-[720px] p-4">
        <LinkedHostsSection client={client as never} />
      </div>
    </div>,
  );
