/**
 * The browser entry for THE PASSWORD-CHANGE CARD AND ITS PENDING STATE (W4-1b): the real `PasswordChangeCardView` (as the Requests
 * modal draws it) and the real `AccountPendingChange` (as the account page draws it), answered by an in-page stand-in for the
 * daemon (synthetic account only).
 *
 *   ?theme=<palette>-<mode>&state=card|unfinished|running|idle
 */
import { createRoot } from 'react-dom/client';
import { AccountPendingChange } from '../../../../app/features/accounts/account-pending-change.tsx';
import { PasswordChangeCardView } from '../../../../app/features/sign-in-approval/password-change-card.tsx';
import { type AccountSummary, PasswordChangeCardSchema } from '../../../../contract/routes/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const state = params.get('state') ?? 'card';

const AT = '2026-12-21T09:00:00.000Z';
const account: AccountSummary = {
  id: 'GITHUB',
  label: 'GitHub work account with a long label',
  fields: { password: true },
  kind: 'login',
  factors: [],
  signIns: [],
  createdAt: AT,
  updatedAt: AT,
  changeUrl: state === 'idle' ? undefined : 'https://github.example.com/settings/security/password/change',
  ...(state === 'unfinished' || state === 'running'
    ? { pendingChange: { startedAt: AT, host: 'github.example.com' } }
    : {}),
};

const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/password-changes') return { cards: [], running: state === 'running' ? ['GITHUB'] : [] };
    throw new Error(`the picture asks nothing of ${route}`);
  },
};

const card = PasswordChangeCardSchema.parse({
  id: `pc_${'0'.repeat(23)}1`,
  ask: 'A7',
  account: { id: 'GITHUB', label: 'GitHub work account with a long label' },
  host: 'github.example.com',
  askedBy: { kind: 'ferret', ferret: 'mvwxxxhv-11b529cb' },
  raisedAt: AT,
});

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto flex max-w-[640px] flex-col gap-4 p-4" data-scene-ready="">
      <section className="kt-panel flex flex-col gap-4 p-panel">
        {state === 'card' ? (
          <PasswordChangeCardView
            askerName="Marlow"
            card={card}
            onAnswer={async choice => ({ kind: 'answered', choice })}
            onDone={() => undefined}
          />
        ) : (
          <AccountPendingChange account={account} busy={false} client={client as never} onSaved={() => undefined} />
        )}
      </section>
    </div>,
  );
