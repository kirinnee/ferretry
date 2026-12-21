/**
 * "THAT WAS ME" on a greyed, lock-dropped turn (`live-draft.tsx`), over fake data: no stream, no machine, no microphone.
 * `?theme=<palette>-<mode>`. The real `LiveDraftBubbles` sits in a stand-in chat column above a stand-in composer, with two dropped
 * turns (another voice, unsure) the way a chat holds them. `window.__claims` records each tap; `window.__expire(turn)` and
 * `window.__fail(turn)` give that turn the late-tap note the machine's snapshot would.
 */
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { LiveDraftBubbles } from '../../../../app/components/live-draft.tsx';
import { RejectedChips } from '../../../../app/features/speaker-lock/rejected-chips.tsx';
import '../../../support/app/hold-chips.ts';
import { attachClaimSender } from '../../../../app/features/speaker-lock/claim.ts';
import type { LiveDraft } from '../../../../app/lib/voice-mode/draft.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const claims: number[] = [];
(window as unknown as { __claims: number[] }).__claims = claims;

const START: readonly LiveDraft[] = [
  { turn: 0, text: 'and tonight it will rain heavily over the whole coast', final: true, notSent: 'other_speaker' },
  { turn: 1, text: 'buy it now today', final: true, notSent: 'speaker_unsure' },
];

function Scene() {
  const [drafts, setDrafts] = useState<readonly LiveDraft[]>(START);
  useEffect(() => {
    const mark = (turn: number, unclaimed: 'expired' | 'failed') =>
      setDrafts(now => now.map(d => (d.turn === turn ? { ...d, unclaimed } : d)));
    const w = window as unknown as Record<string, unknown>;
    w.__expire = (turn: number) => mark(turn, 'expired');
    w.__fail = (turn: number) => mark(turn, 'failed');
    return attachClaimSender('ferret-1', turn => claims.push(turn));
  }, []);
  return (
    <main
      data-fake-chat=""
      style={{ margin: '0 auto', maxWidth: 720, padding: 16, display: 'flex', flexDirection: 'column' }}
    >
      <p style={{ margin: '0 0 12px' }}>Ferret: I fixed the login redirect. Anything else?</p>
      <LiveDraftBubbles drafts={drafts} rows={[]} />
      <RejectedChips drafts={drafts} ferretId="ferret-1" />
      <textarea aria-label="Message" data-fake-composer="" defaultValue="" style={{ width: '100%' }} />
    </main>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<Scene />);
