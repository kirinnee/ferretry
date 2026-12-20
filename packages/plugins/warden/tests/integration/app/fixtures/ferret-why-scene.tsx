/**
 * The browser entry for "why a ferret is where it is" (Surfaces S4) over fake data: the REAL Warden chip beside a stand-in
 * for Ferrets' status word (another package is reached only through its contract), as the ferret toolbar draws them: inside
 * the REAL `ferret.toolbar` slot and panel classes, so the app's own toolbar CSS lays them out (`shell.css`: one wrapping row,
 * and below 768px one nowrap row that scrolls sideways).
 *
 *   ?case=by-you|by-warden|self-finished|checking|nudged|interrupted
 *   &theme=<family>-<mode>
 */
import { createRoot } from 'react-dom/client';
import { FerretWhyChip } from '../../../../app/features/warden/ferret-why.tsx';
import { stepChip, stoppedChip } from '../../../../app/features/warden/ferret-why-model.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const which = params.get('case') ?? 'by-you';

const FERRET = 'mvuc7tsf-0c3d50df';
const subject = { ferret: FERRET, parent: 'mvuc7tsl-99999999' };

const cause = (kind: 'owner' | 'warden' | 'ferret', reason: string, id?: string) =>
  ({
    at: '2026-12-19T11:00:00.000Z',
    act: 'stop',
    actor: { kind, ...(id === undefined ? {} : { id }) },
    reason,
  }) as never;

const WHY = {
  'by-you': {
    state: 'stopped',
    why: {
      kind: 'stopped',
      actor: 'owner',
      chip: stoppedChip(cause('owner', 'stopping for the night'), subject),
    },
  },
  'by-warden': {
    state: 'stopped',
    why: {
      kind: 'stopped',
      actor: 'warden',
      chip: stoppedChip(cause('warden', 'no answer after a nudge and an interrupt'), subject),
    },
  },
  'self-finished': {
    state: 'stopped',
    why: { kind: 'stopped', actor: 'self', chip: stoppedChip(cause('ferret', 'all done', FERRET), subject) },
  },
  checking: { state: 'working', why: { kind: 'step', step: 'checking', chip: stepChip('checking') } },
  nudged: { state: 'working', why: { kind: 'step', step: 'nudged', chip: stepChip('nudged') } },
  interrupted: { state: 'working', why: { kind: 'step', step: 'interrupted', chip: stepChip('interrupted') } },
} as const;

const chosen = WHY[which as keyof typeof WHY] ?? WHY['by-you'];

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="fy-slot" data-slot="ferret.toolbar" data-case={which}>
    <div className="fy-panel" data-panel="ferrets.status">
      {/* Ferrets' own `.fy-ferret-status` treatment (muted, --text-sm), which the why must match. */}
      <span
        className="inline-flex items-center"
        data-stand-in="status"
        style={{ color: 'var(--muted)', fontSize: 'var(--text-sm)', gap: 6, whiteSpace: 'nowrap' }}
      >
        {chosen.state === 'stopped' ? 'Stopped' : 'Working'}
      </span>
    </div>
    <div className="fy-panel" data-panel="warden.ferret-why">
      <FerretWhyChip why={chosen.why as never} />
    </div>
  </div>,
);
