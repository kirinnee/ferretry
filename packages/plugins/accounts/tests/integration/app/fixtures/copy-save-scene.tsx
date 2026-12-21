/**
 * The browser entry for THE SAVE-TO-ACCOUNT CARD (W2-4b): the real `CopySaveCard` with its owner account picker (synthetic data).
 *
 *   ?theme=<palette>-<mode>&state=suggested|replaces|new|bare
 */
import { createRoot } from 'react-dom/client';
import { CopySaveCard } from '../../../../app/features/sign-in-approval/copy-save-card.tsx';
import { CopySaveViewSchema } from '../../../../contract/routes/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const state = params.get('state') ?? 'suggested';

const base = {
  id: `cs_${'0'.repeat(23)}1`,
  ferret: 'mvwxxxhv-11b529cb',
  handle: 'key',
  state: 'pending',
  from: 'dashboard.stripe.com',
  length: 32,
  account: { id: 'ACME', label: 'Acme production payments', isNew: false },
  field: { label: 'API key', replaces: false },
  profile: 'work',
  choices: {
    accounts: [
      { id: 'ACME', label: 'Acme production payments', fields: [], revision: 'r1' },
      { id: 'BETA', label: 'Beta staging', fields: ['API key'], revision: 'r1' },
    ],
    canCreate: true,
  },
  raisedAt: '2026-12-20T09:00:00.000Z',
  expiresAt: '2099-12-20T09:15:00.000Z',
};
const variants: Record<string, Record<string, unknown>> = {
  suggested: {},
  replaces: {
    account: { id: 'BETA', label: 'Beta staging', isNew: false },
    field: { label: 'API key', replaces: true },
  },
  new: { account: { label: 'dashboard.stripe.com', isNew: true } },
  bare: { choices: { accounts: [], canCreate: false } },
};

const save = CopySaveViewSchema.parse({ ...base, ...variants[state] });
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-[640px] p-4" data-scene-ready="">
      <section className="kt-panel p-panel">
        <CopySaveCard
          onDecide={async decision => ({ ...save, state: decision === 'save' ? 'saved' : 'declined' })}
          save={save}
        />
      </section>
    </div>,
  );
