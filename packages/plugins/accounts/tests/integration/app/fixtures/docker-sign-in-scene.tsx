/**
 * The browser entry for DOCKER SIGN-IN (W3-3a2): the real `DockerSignInPanel`, answered by an in-page stand-in for the
 * daemon (no account, no value: the panel holds none).
 *
 *   ?theme=<palette>-<mode>
 *   ?state=off|on|mac|held     off is the default; mac is a machine that is not Linux; held answers a turn-on with "waits for the owner"
 */
import { createRoot } from 'react-dom/client';
import { DockerSignInPanel } from '../../../../app/features/accounts/docker-sign-in-panel.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const state = params.get('state') ?? 'off';

let enabled = state === 'on';
const program = { found: true as const, path: '/usr/bin/docker' };
const client = {
  call: async (route: string, init?: { body?: { enabled: boolean } }) => {
    if (route === 'GET /v1/accounts/docker-sign-in') return { enabled, supported: state !== 'mac', program };
    if (route === 'PUT /v1/accounts/docker-sign-in') {
      if (state === 'held' && init?.body?.enabled === true)
        throw Object.assign(new Error('waits for the owner'), { code: 'held_for_owner', status: 409 });
      enabled = init?.body?.enabled === true;
      return { enabled, supported: state !== 'mac', program };
    }
    throw new Error(`the picture asks nothing of ${route}`);
  },
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto flex max-w-[640px] flex-col gap-4 p-4" data-scene-ready="">
      <section className="kt-panel flex flex-col gap-4 p-panel">
        <DockerSignInPanel client={client as never} />
      </section>
    </div>,
  );
