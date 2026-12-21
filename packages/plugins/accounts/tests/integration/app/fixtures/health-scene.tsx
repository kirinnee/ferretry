import { createRoot } from 'react-dom/client';
import { AccountsSurface } from '../../../../app/features/accounts/accounts-surface.tsx';
import { list } from '../../../support/app/accounts-fixtures.ts';

const original = list();
const fixture = {
  ...original,
  accounts: original.accounts.map(account => (account.id === 'GITHUB' ? { ...account, factors: [] } : account)),
};

const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/accounts') return fixture;
    if (route === 'GET /v1/accounts/look-alike') return { v: 1, groups: [] };
    if (route === 'GET /v1/accounts/health')
      return {
        v: 1,
        accounts: {
          GITHUB: { reused: ['GITHUB_WORK'], strength: 'weak', old: true, twoFactorAvailable: true },
          GITHUB_WORK: { reused: ['GITHUB'], strength: 'fair', old: false, twoFactorAvailable: false },
          GOOGLE: { reused: [], strength: 'good', old: false, twoFactorAvailable: false },
        },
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
