/** Throwaway scene: Warden "When a login runs out" with the long number label (invented values). ?theme=studio-light|studio-dark */
import { createRoot } from 'react-dom/client';
import { MoveToAnotherLogin } from '../../../../app/features/warden/form/login-runs-out.tsx';
import { wardenConfig } from '../../../support/app/warden.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const base = wardenConfig();
const value = {
  ...base,
  autoMove: { ...base.autoMove, enabled: true, when: ['rate_limited'], targets: [], forceStopBackground: false, waitMinutes: 10 },
} as typeof base;
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main data-scene-ready="" style={{ padding: 16, maxWidth: 724 }}>
      <div className="fy-wf">
        <MoveToAnotherLogin value={value} errors={{}} runtimes={[]} onChange={() => undefined} />
      </div>
    </main>,
  );
