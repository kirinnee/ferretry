/**
 * The browser entry for MAKE A PASSWORD AND HISTORY (W4-1a): the real `AccountPassword` and `AccountHistory` in the
 * account page's panel, answered by an in-page stand-in for the daemon (synthetic account only).
 *
 *   ?theme=<palette>-<mode>
 */
import { createRoot } from 'react-dom/client';
import type { AccountSummary } from '../../../../contract/routes/index.ts';
import { AccountHistory, AccountPassword } from '../../../../app/features/accounts/account-password.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const AT = '2026-12-19T09:00:00.000Z';
const account: AccountSummary = {
  id: 'GITHUB',
  label: 'GitHub work',
  fields: { password: true },
  kind: 'login',
  history: { kept: 10, lastChangedAt: AT },
  factors: [],
  signIns: [],
  createdAt: AT,
  updatedAt: AT,
};

const client = {
  call: async (route: string, init?: { body?: { style: string } }) => {
    if (route === 'POST /v1/accounts/:id/password/generate')
      return {
        account: 'GITHUB',
        style: init?.body?.style ?? 'random',
        length: 24,
        ruleApplied: true,
        keptOld: true,
      };
    if (route === 'GET /v1/accounts/:id/history')
      return {
        account: 'GITHUB',
        passwords: [{ replacedAt: AT }],
        uses: [
          { by: 'you', where: 'github.com', at: AT },
          { by: 'mxv1ykyn-43e41e13', where: 'sudo@a-very-long-host-name.internal.example.com', at: AT },
          { by: 'you', where: 'gist.github.com', at: AT },
        ],
      };
    throw new Error(`the picture asks nothing of ${route}`);
  },
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto flex max-w-[640px] flex-col gap-4 p-4" data-scene-ready="">
      <section className="kt-panel flex flex-col gap-4 p-panel">
        <AccountPassword account={account} busy={false} client={client as never} onSaved={() => undefined} />
        <AccountHistory account={account} client={client as never} />
      </section>
    </div>,
  );
