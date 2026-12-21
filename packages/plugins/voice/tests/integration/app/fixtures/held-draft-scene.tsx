/**
 * V3: words the machine HOLDS are one "Not sent yet" bubble that grows, over fake data (no stream, no machine, no microphone).
 * `?theme=<palette>-<mode>` and `?scene=held|grown|expired`. The real `LiveDraftBubbles` sits in a stand-in chat column above a
 * stand-in composer. Built through the real draft reducer, so what is drawn is what the page would draw.
 */
import { createRoot } from 'react-dom/client';
import { LiveDraftBubbles } from '../../../../app/components/live-draft.tsx';
import { RejectedChips } from '../../../../app/features/speaker-lock/rejected-chips.tsx';
import '../../../support/app/hold-chips.ts';
import { type DraftState, draftOnSnapshot, draftOnWords, NO_DRAFTS } from '../../../../app/lib/voice-mode/draft.ts';
import type { StreamSnapshot } from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'held';

const snap = (patch: Partial<StreamSnapshot>): StreamSnapshot => ({
  v: 2,
  state: 'listening',
  nonce: 'eeeeeeeeeeeeeeee',
  turn: 0,
  ...patch,
});
const held = (state: DraftState, turn: number, text: string): DraftState => {
  let next = draftOnSnapshot(state, snap({ state: 'hearing', turn }));
  next = draftOnWords(next, { turn, text, final: false });
  next = draftOnSnapshot(next, snap({ state: 'working', turn }));
  next = draftOnWords(next, { turn, text, final: false });
  return draftOnSnapshot(next, snap({ turn }));
};

let state = held(NO_DRAFTS, 1, 'Our budget for dinner is');
if (scene === 'grown') {
  state = held(state, 2, 'Our budget for dinner is thirty dollars and');
  state = held(
    state,
    3,
    'Our budget for dinner is thirty dollars and we want somewhere quiet near the station on Friday evening',
  );
}
if (scene === 'expired') {
  state = held(NO_DRAFTS, 1, 'okay');
  state = held(state, 2, 'okay so');
  state = held(state, 3, 'okay so then maybe');
  state = draftOnWords(state, { turn: 3, text: 'okay so then maybe', final: true });
  state = draftOnSnapshot(state, snap({ turn: 4, last: { turn: 3, outcome: 'dropped', code: 'speaker_unsure' } }));
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <main
    data-fake-chat=""
    style={{ margin: '0 auto', maxWidth: 720, padding: 16, display: 'flex', flexDirection: 'column' }}
  >
    <p style={{ margin: '0 0 12px' }}>Ferret: Where would you like to eat on Friday?</p>
    <div className="kt-bubble-row" style={{ marginBottom: 8 }}>
      <div className="kt-bubble" style={{ padding: '8px 12px' }}>
        Something quiet, please.
      </div>
    </div>
    <LiveDraftBubbles drafts={state.drafts} rows={[]} />
    <RejectedChips drafts={state.drafts} ferretId="ferret-1" />
    <textarea aria-label="Message" data-fake-composer="" defaultValue="" style={{ width: '100%' }} />
  </main>,
);
