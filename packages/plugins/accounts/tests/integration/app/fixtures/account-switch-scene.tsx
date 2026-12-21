/**
 * The browser entry for THE ACCOUNT SWITCH (W1-10): the real `AccountSwitchPanel` in the account page's panel, answered by
 * an in-page stand-in for the daemon (synthetic account only).
 *
 *   ?theme=<palette>-<mode>&start=ask-first|auto|never
 *   &refuse=1  the stand-in refuses the write, as a cancelled passkey does
 *   &seeds=1   the account keeps a code seed: the red one-factor line and the "codes made here" choice show
 *   &paused=1  the account's rule is paused (W1-12): the switch reads Ask first and says why
 *
 * Turning Use automatically on is stage -> passkey -> commit and needs the shell's prompt, so this picture shows it
 * the way the daemon reads it afterwards (`start=auto`); the flow itself is the unit panel test's.
 */
import { createRoot } from 'react-dom/client';
import { AccountSwitchPanel, OneFactorLine } from '../../../../app/features/accounts/account-switch.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
let current = params.get('start') ?? 'ask-first';
const seeds = params.get('seeds') === '1' ? 1 : 0;

const client = {
  call: async (route: string, init?: { body?: { switch: string } }) => {
    if (route === 'GET /v1/accounts/switches')
      return {
        switches: { GITHUB: current },
        ...(params.get('paused') === '1' ? { paused: { GITHUB: 'Paused: not used for 60 days' } } : {}),
      };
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
        {seeds === 0 ? null : <OneFactorLine />}
        <AccountSwitchPanel account="GITHUB" client={client as never} seeds={seeds} />
      </section>
    </div>,
  );
