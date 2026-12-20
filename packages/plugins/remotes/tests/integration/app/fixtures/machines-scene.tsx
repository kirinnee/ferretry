/**
 * The browser entry for Settings › Machines over FAKE data (no daemon): the REAL `MachinesTab` inside a scroll area like the shell's.
 *
 *   ?theme=<family>-<mode>&state=list|empty
 *
 * The code it mints is made up (`ABCD-2345`): a committed screenshot of a real one would be a real leak.
 */
import { createRoot } from 'react-dom/client';
import { MachinesTab } from '../../../../app/machines-tab.tsx';
import { devicesView, linked, mint, registered } from '../../../support/machines.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const empty = params.get('state') === 'empty';

const devices = empty
  ? []
  : [registered('a', 'Mac mini (home)'), registered('b', 'Android VM 1 (EC2)'), registered('c', 'Browser box')];
const live = empty
  ? []
  : [linked('a', 'Mac mini (home)', ['ios', 'watchos', 'browser']), linked('c', 'Browser box', ['browser', 'proxy'])];
const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/pair/devices') return devicesView(devices);
    if (route === 'GET /v1/remotes') return { workers: live };
    if (route === 'POST /v1/pair/code')
      return mint({ expiresAt: new Date(Date.now() + 118_000).toISOString() as never });
    return {};
  },
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-scroll="" style={{ height: '100dvh', overflowY: 'auto' }} data-scene-ready="">
      <div className="mx-auto max-w-[720px] p-4">
        <MachinesTab client={client as never} />
      </div>
    </div>,
  );
