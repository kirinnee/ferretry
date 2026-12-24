// A throwaway picture entry: the real AccountsSurface over an in-page stand-in for the daemon (synthetic accounts only).
import { createRoot } from 'react-dom/client';
import { AccountsSurface } from '../../../../app/features/accounts/accounts-surface.tsx';
import { list } from '../../../support/app/accounts-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/accounts') return list();
    if (route === 'GET /v1/accounts/look-alike') return { v: 1, groups: [] };
    throw new Error(`the picture asks nothing of ${route}`);
  },
};
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-[760px] p-4" data-scene-ready="">
      <AccountsSurface client={client as never} />
    </div>,
  );
