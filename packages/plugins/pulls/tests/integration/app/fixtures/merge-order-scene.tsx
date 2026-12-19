/**
 * The browser entry for the merge-bar shots: the REAL `MergeBar` over a scripted client and FAKE data.
 *
 *   ?theme=<family>-<mode>   ?state=plain|held|queue-held   (what the merge state read says)
 */
import { createRoot } from 'react-dom/client';
import { MergeBar } from '../../../../app/features/merge/merge-bar.tsx';
import type { PullsClient } from '../../../../app/lib/client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const state = params.get('state') ?? 'plain';

const ORDER = {
  waitsOn: ['octo-fake/argon-demo#12'],
  words:
    "Not yet: this pull request ships after octo-fake/argon-demo#12 (the project's repo order). Merge that one first.",
};

const client: PullsClient = {
  call: (async (route: string) => {
    if (route.endsWith('/poster')) return { id: 'github-4242', login: 'octo-fake' };
    if (route.endsWith('/merge-state'))
      return {
        queue: { enabled: state === 'queue-held' },
        approval: { decision: 'approved', viewerIsAuthor: false, canBypass: false },
        ...(state === 'plain' ? {} : { order: ORDER }),
        fetchedAt: '2026-12-19T00:00:00.000Z',
      };
    return { kind: 'merged', replayed: false };
  }) as PullsClient['call'],
};

createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="grid gap-md p-md" data-merge-scene="">
    <MergeBar
      client={client}
      address={{ project: '11111111-1111-4111-8111-111111111111', owner: 'octo-fake', name: 'zinc-demo', number: 13 }}
      pull={{ state: 'open', draft: false, headSha: 'b'.repeat(40), review: 'approved', ci: 'passing' }}
      onChanged={() => undefined}
    />
  </main>,
);
