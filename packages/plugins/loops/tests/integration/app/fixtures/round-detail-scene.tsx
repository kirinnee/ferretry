/**
 * The browser entry for the Loops rounds panel with a step back on it: the REAL `RoundDetailSections` under the real
 * `round-detail.css` and the design system, over fake data (no daemon, no real task). A layout check of the row the step back adds,
 * not the render check on a real daemon.
 *
 *   ?theme=studio-light|studio-dark
 *   ?long=1   an invariant and a reason long enough to wrap twice at a phone width
 */
import { createRoot } from 'react-dom/client';
import '../../../../app/views/round-detail.css';
import { RoundDetailSections } from '../../../../app/views/round-detail.tsx';
import { RoundDetailSchema } from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const long = params.get('long') === '1';

const detail = RoundDetailSchema.parse({
  task: 'F12',
  run: { state: 'active', reason: null },
  round: { n: 4, state: 'reviewing', headSha: 'a'.repeat(40), visit: 1, missed: false, total: 4 },
  verdicts: [],
  needs: [
    {
      id: 'fnd-9',
      issue: 'iss-9',
      reviewer: 'fy-review',
      lens: 'rules',
      file: 'src/orders/write.ts',
      line: 41,
      severity: 'high',
      text: 'A blank name still writes a row',
      evidence: [{ kind: 'test', detail: 'blank.test.ts: writes a row' }],
      outsideDiff: false,
    },
  ],
  verify: [],
  notes: [],
  rulings: 0,
  judge: null,
  headStatus: 'Checkpoint on aaaaaaa; the work folder is now at aaaaaaa',
  breaker: null,
  stepBack: {
    afterRound: 3,
    decision: 'redesign',
    invariant: long
      ? 'every write to an order goes through the one validated door in orders/write.ts, never straight to the table, so a blank name can never reach a row'
      : 'one owner per row',
    why: long
      ? 'Three rounds found three different doors into the table (the importer, the editor and the bulk path); another patch would find a fourth.'
      : 'three rounds, three doors',
  },
  watch: null,
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <div data-scene="" style={{ padding: 16, maxWidth: 720 }}>
    <RoundDetailSections detail={detail} now={Date.parse('2026-12-20T12:00:00.000Z')} />
  </div>,
);
