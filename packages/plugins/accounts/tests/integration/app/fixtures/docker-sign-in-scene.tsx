/**
 * The browser entry for DOCKER SIGN-IN (W3-3a2): the real `DockerSignInPanel`, answered by an in-page stand-in for the
 * daemon (no account, no value: the panel holds none).
 *
 *   ?theme=<palette>-<mode>
 *   ?program=short|long|none|refused   which docker the line shows: /usr/bin/docker, the long Nix client path, none found, or the plain client refused
 *   ?state=off|on|mac|held     off is the default; mac is a machine that is not Linux; held answers a turn-on with "waits for the owner"
 */
import { createRoot } from 'react-dom/client';
import { DockerSignInPanel } from '../../../../app/features/accounts/docker-sign-in-panel.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const state = params.get('state') ?? 'off';

let enabled = state === 'on';
const shown = params.get('program') ?? 'short';
const program =
  shown === 'long'
    ? {
        found: true as const,
        path: '/nix/store/1wwgvzgq1v3ni46v5qrc1nsrn9yqb7hq-docker-29.9.1/libexec/docker/docker',
      }
    : shown === 'none'
      ? { found: false as const, why: 'No docker was found in a trusted place on this machine.' }
      : shown === 'refused'
        ? {
            found: false as const,
            why: "The plain docker client in this Nix package (/nix/store/1wwgvzgq1v3ni46v5qrc1nsrn9yqb7hq-docker-29.9.1/libexec/docker/docker) is not a root-owned file in root-owned folders, so nothing ran, and Ferretry does not fall back to the package's wrapper. Install your system's docker client package (on Ubuntu: docker.io) and put it first on Ferretry’s path.",
          }
        : { found: true as const, path: '/usr/bin/docker' };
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
