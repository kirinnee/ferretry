import { createRoot } from 'react-dom/client';
import { AccountsSurface } from '../../../../app/features/accounts/accounts-surface.tsx';
import { list } from '../../../support/app/accounts-fixtures.ts';

const key = (name: string, seed: string, state: 'registered' | 'incomplete') => ({
  projectId: `2f4e8f1c-8d0a-4a41-9d3a-0f7b5f2a9c1${seed}`,
  projectName: name,
  publicKey: `ssh-ed25519 ${seed.repeat(34)} Ferretry · ${name}`,
  fingerprint: `SHA256:${'A'.repeat(43)}`,
  state,
});
const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/accounts') return list();
    if (route === 'GET /v1/accounts/look-alike') return { v: 1, groups: [] };
    if (route === 'GET /v1/accounts/git-accounts')
      return {
        available: true,
        accounts: [
          {
            id: 'github-1',
            provider: 'github',
            host: 'github.com',
            login: 'a-very-long-github-login-name-that-wraps',
            connectedAt: '2026-12-01T00:00:00.000Z',
            token: {
              held: true,
              scopes: ['repo', 'read:org', 'admin:public_key', 'admin:ssh_signing_key', 'user:email'],
            },
            signing: { kind: 'gpg', fingerprint: 'C'.repeat(40) },
            projectKeys: [
              key('ferretry', '1', 'registered'),
              key('a project with a rather long display name', '2', 'incomplete'),
            ],
          },
          {
            id: 'github-2',
            provider: 'github',
            host: 'github.com',
            login: 'octo',
            connectedAt: '2026-12-02T00:00:00.000Z',
            needsReconnect: true,
            token: { held: true, scopes: [] },
            projectKeys: [],
          },
        ],
      };
    throw new Error('Unavailable in the synthetic preview');
  },
};
document.documentElement.dataset.theme = 'studio-light';
createRoot(document.getElementById('root')!).render(
  <main className="mx-auto max-w-[48rem] p-4">
    <AccountsSurface client={client as never} />
  </main>,
);
