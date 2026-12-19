/**
 * The browser entry for THE ACCOUNT SWITCH (W1-10): the real `AccountSwitchPanel` in the account page's panel, answered by
 * an in-page stand-in for the daemon (synthetic account only).
 *
 *   ?theme=<palette>-<mode>&start=ask-first|auto|never
 *   &refuse=1  the stand-in refuses the write, as a cancelled passkey does
 *   &seeds=1   the account keeps a code seed: the red one-factor line and the "codes made here" pin show
 */
import { createRoot } from 'react-dom/client';
import { AccountSwitchPanel, OneFactorLine } from '../../../../app/features/accounts/account-switch.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
let current = params.get('start') ?? 'ask-first';
let codes = false;
const seeds = params.get('seeds') === '1' ? 1 : 0;

const client = {
  call: async (route: string, init?: { body?: { switch?: string; codesHere?: boolean } }) => {
    if (route === 'GET /v1/accounts/switches') return { switches: { GITHUB: current }, codesHere: { GITHUB: codes } };
    if (route === 'PUT /v1/accounts/:id/switch') {
      if (params.get('refuse') === '1') throw Object.assign(new Error('refused'), { status: 500 });
      current = init?.body?.switch ?? current;
      if (init?.body?.switch !== undefined && init.body.switch !== 'auto') codes = false;
      codes = init?.body?.codesHere ?? codes;
      return { switches: { GITHUB: current }, codesHere: { GITHUB: codes } };
    }
    throw new Error(`the picture asks nothing of ${route}`);
  },
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-[640px] p-4" data-scene-ready="">
      <section className="kt-panel p-panel">
        {seeds === 0 ? null : <OneFactorLine />}
        <AccountSwitchPanel account="GITHUB" client={client as never} seeds={seeds} />
      </section>
    </div>,
  );
