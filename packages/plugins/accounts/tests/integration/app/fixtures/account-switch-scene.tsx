/**
 * The browser entry for THE ACCOUNT SWITCH (W1-10): the real `AccountSwitchPanel` in the account page's panel, answered by
 * an in-page stand-in for the daemon (synthetic account only).
 *
 *   ?theme=<palette>-<mode>&start=ask-first|auto|never
 *   &refuse=1  the stand-in refuses the write, as a cancelled passkey does
 */
import { createRoot } from 'react-dom/client';
import { AccountSwitchPanel } from '../../../../app/features/accounts/account-switch.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
let current = params.get('start') ?? 'ask-first';

const client = {
  call: async (route: string, init?: { body?: { switch: string } }) => {
    if (route === 'GET /v1/accounts/switches') return { switches: { GITHUB: current } };
    if (route === 'PUT /v1/accounts/:id/switch') {
      if (params.get('refuse') === '1') throw Object.assign(new Error('refused'), { status: 500 });
      current = init?.body?.switch ?? current;
      return { switches: { GITHUB: current } };
    }
    throw new Error(`the picture asks nothing of ${route}`);
  },
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-[640px] p-4" data-scene-ready="">
      <section className="kt-panel p-panel">
        <AccountSwitchPanel account="GITHUB" client={client as never} />
      </section>
    </div>,
  );
