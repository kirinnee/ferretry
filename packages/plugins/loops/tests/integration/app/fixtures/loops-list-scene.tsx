/**
 * The browser entry for "the loops list on a phone": the REAL `LoopsPage` over a scripted daemon answer — an on loop with a long title,
 * a halted one with spend unknown, and a paused one — under the app's own stylesheet and a theme.
 *
 *   ?theme=<family>-<mode>
 */
import { createRoot } from 'react-dom/client';
import { loopsRuntimeOf } from '../../../../app/lib/loops-runtime.ts';
import { LoopsPage } from '../../../../app/views/loops-page.tsx';
import { listAnswer, loopRow, summary } from '../../../support/app-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const LONG = 'Review every pull request I open against the release branch and keep going until it is READY';
const answer = listAnswer({
  rows: [
    loopRow({ id: 'L1', slug: 'a', title: LONG }, { title: LONG }),
    loopRow(
      { id: 'L2', slug: 'b', title: 'Nightly bench', state: 'halted', failClass: 'timeout', failStreak: 2 },
      { title: 'Nightly bench' },
    ),
    loopRow({ id: 'L3', slug: 'c', title: 'Babysit red PRs', state: 'paused' }, { title: 'Babysit red PRs' }),
  ],
  summaries: {
    L1: summary(),
    L2: summary({ usdToday: null, last: { state: 'failed', outcome: null, reasonClass: 'timeout', endedAt: null } }),
    L3: summary({ runsToday: 8 }),
  },
});

const runtime = loopsRuntimeOf({ call: async () => answer } as never);
createRoot(document.getElementById('root') as HTMLElement).render(
  <LoopsPage runtime={runtime} now={() => Date.parse('2026-12-09T20:00:00.000Z')} />,
);
