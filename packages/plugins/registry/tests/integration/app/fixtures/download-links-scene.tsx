/** Real owner surface over invented machine data. Every address/QR is an inert, runtime-built fake. */
import { createRoot } from 'react-dom/client';
import { RegistrySurface } from '../../../../app/features/registries/registries-surface.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import {
  downloadLink,
  downloadList,
  downloadPreview,
  LINK_ID,
  madeDownload,
} from '../../../unit/app/support/download-links.ts';
import { ownedRegistry } from '../../../unit/app/support/registry-views.ts';
import { fakeClient } from '../../../unit/app/support/registry-client.ts';

document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') ?? 'studio-light';
let ended = false;
const fake = fakeClient({
  'GET /v1/registries': () => ({ registries: [ownedRegistry({ publisherName: 'studio-mac' })] }),
  'GET /v1/registries?sourceState=1': () => ({ registries: [ownedRegistry({ publisherName: 'studio-mac' })] }),
  'GET /v1/registry-links': () =>
    downloadList([
      downloadLink({ kind: 'public', opens: 3, state: ended ? 'ended' : 'live' }),
      downloadLink({ linkId: `lnk_${'u'.repeat(22)}`, state: 'used', opens: 1 }),
    ]),
  'GET /v1/registry-links/store': () => ({ available: true, sentence: 'Ready' }),
  'POST /v1/registry-links/preview': () => downloadPreview(),
  'POST /v1/registry-links': body => {
    const request = body as { kind: string; expires: string; installCap?: number };
    return madeDownload({
      kind: request.kind,
      ...(request.expires === 'never' ? { expiresAt: undefined } : {}),
      installCap: request.installCap,
    });
  },
  [`POST /v1/registry-links/${LINK_ID}/copy`]: () => ({ url: madeDownload().url }),
  [`DELETE /v1/registry-links/${LINK_ID}`]: () => {
    ended = true;
    return downloadLink({ state: 'ended' });
  },
  'GET /v1/registry-members': () => ({ members: [] }),
});
const seen = window as unknown as { __linkCalls: typeof fake.calls; __shares: string[] };
seen.__linkCalls = fake.calls;
seen.__shares = [];
Object.defineProperty(navigator, 'share', {
  configurable: true,
  value: async (data: ShareData) => {
    seen.__shares.push(data.text ?? '');
  },
});
createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="mx-auto max-w-2xl p-panel">
    <RegistrySurface connection={daemonConnection({ daemonId: 'alpha' })} createClient={fake.factory} />
  </main>,
);
