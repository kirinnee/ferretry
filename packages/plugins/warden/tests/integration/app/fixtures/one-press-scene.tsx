/** Throwaway look at the one-press page: the REAL Warden settings card over invented names, state held in the scene. */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { WardenConfigCard } from '../../../../app/features/warden/warden-config-card.tsx';
import type { WardenConfig, WardenConfigView } from '../../../../app/wire.ts';
import { wardenConfig } from '../../../support/app/warden.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const jevState = (params.get('jev') ?? 'missing') as 'set' | 'missing' | 'not_named';
const viewOf = (config: WardenConfig): WardenConfigView => ({ config, accounts: config.accounts, warnings: [] });
const LOGINS_START = [
  { id: 'alpha', label: 'Work login', on: false },
  { id: 'beta', label: 'Home login', on: true },
];

function Scene() {
  const [base, setBase] = useState(
    viewOf(wardenConfig({ investigation: { effort: 'high' } as WardenConfig['investigation'] })),
  );
  const [draft, setDraft] = useState(base.config);
  const [logins, setLogins] = useState(LOGINS_START);
  const [markOn, setMarkOn] = useState<ReadonlySet<string>>(new Set(['beta']));
  return (
    <div style={{ maxWidth: 980, margin: '0 auto', padding: 16 }}>
      <WardenConfigCard
        view={base}
        draft={draft}
        onChange={setDraft}
        jevKey={{ state: jevState }}
        marks={logins}
        markOn={markOn}
        onMarkChange={(id, next) =>
          setMarkOn(current => {
            const copy = new Set(current);
            if (next) copy.add(id);
            else copy.delete(id);
            return copy;
          })
        }
        saved={false}
        onSave={() => {
          setBase(viewOf(draft));
          // The machine has the marks now: the page reads them again after a Save.
          setLogins(current => current.map(login => ({ ...login, on: markOn.has(login.id) })));
        }}
      />
    </div>
  );
}
const root = document.getElementById('root') ?? document.body.appendChild(document.createElement('div'));
createRoot(root).render(<Scene />);
