/**
 * The browser entry for "why a ferret is where it is" (Surfaces S4) over fake data: the REAL Warden chip beside a stand-in
 * for Ferrets' status word (another package is reached only through its contract), as the ferret toolbar draws them.
 *
 *   ?case=by-you|by-warden|checking|nudged|interrupted
 *   &theme=<family>-<mode>
 */
import { createRoot } from 'react-dom/client';
import { FerretWhyChip } from '../../../../app/features/warden/ferret-why.tsx';
import { stepChip, stoppedChip } from '../../../../app/features/warden/ferret-why-model.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const which = params.get('case') ?? 'by-you';

const cause = (kind: 'owner' | 'warden', reason: string) =>
  ({ at: '2026-12-19T11:00:00.000Z', act: 'stop', actor: { kind }, reason }) as never;

const WHY = {
  'by-you': {
    state: 'stopped',
    why: {
      kind: 'stopped',
      actor: 'owner',
      chip: stoppedChip(cause('owner', 'stopping for the night')),
    },
  },
  'by-warden': {
    state: 'stopped',
    why: {
      kind: 'stopped',
      actor: 'warden',
      chip: stoppedChip(cause('warden', 'no answer after a nudge and an interrupt')),
    },
  },
  checking: { state: 'working', why: { kind: 'step', step: 'checking', chip: stepChip('checking') } },
  nudged: { state: 'working', why: { kind: 'step', step: 'nudged', chip: stepChip('nudged') } },
  interrupted: { state: 'working', why: { kind: 'step', step: 'interrupted', chip: stepChip('interrupted') } },
} as const;

const chosen = WHY[which as keyof typeof WHY] ?? WHY['by-you'];

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="flex flex-wrap items-center gap-2 p-3" data-case={which}>
    <span className="inline-flex items-center gap-1 text-cell text-muted" data-stand-in="status">
      {chosen.state === 'stopped' ? 'Stopped' : 'Working'}
    </span>
    <FerretWhyChip why={chosen.why as never} />
  </div>,
);
