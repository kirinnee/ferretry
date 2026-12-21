/** The real overview over a fixed fake outage and two ferrets; no real machine or network probe. */
import { createRoot } from 'react-dom/client';
import { WardenOverview } from '../../../../app/features/warden/warden-overview.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { Screens } from '../../../support/app/screens.tsx';
import { wardenAgenda, wardenFlag, wardenStatus } from '../../../support/app/warden.ts';

document.documentElement.dataset.theme = 'studio-light';
const status = wardenStatus({
  network: { offline: true, since: '2026-12-21T18:42:00.000Z' },
  flags: [wardenFlag({ ferret: 'fake-a', name: 'First' }), wardenFlag({ ferret: 'fake-b', name: 'Second' })],
});
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main className="fy-page" style={{ padding: 16 }}>
      <Screens>
        <WardenOverview
          connection={daemonConnection({ daemonId: 'fake-machine' })}
          status={{ status: 'ready', view: status }}
          attention={{ status: 'ready', view: wardenAgenda() }}
          now={Date.parse('2026-12-21T18:50:00.000Z')}
          settingsHref="/settings"
          onSweep={() => undefined}
          onOpenReport={() => undefined}
        />
      </Screens>
    </main>,
  );
