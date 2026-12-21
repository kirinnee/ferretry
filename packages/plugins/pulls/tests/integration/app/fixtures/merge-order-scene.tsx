/**
 * The browser entry for the merge-bar shots: the REAL `MergeBar` over a scripted client and FAKE data.
 *
 *   ?theme=<family>-<mode>   ?state=plain|held|queue-held|task|task-more   (what the merge state read says)
 *
 * `task` and `task-more` are held by the BOARD's task waits (a stack, 32 build-after dependencies): their sentence is what the
 * daemon's one reader (`readMergeOrder`, through `mergeHoldWords`) says for that gate, not a hand-typed string.
 */
import { createRoot } from 'react-dom/client';
import type { BoardMergeGateResponse } from '../../../../../board/contract/index.ts';
import { readMergeOrder } from '../../../../daemon/features/merge/order.ts';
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

const taskGate = (count: number): BoardMergeGateResponse =>
  ({
    pr: 'https://github.com/octo-fake/zinc-demo/pull/13',
    unit: [{ id: 'F2' }],
    linking: [{ id: 'F2' }],
    waits: Array.from({ length: count }, (_, index) => ({
      card: { id: 'F2' },
      on: { id: count === 1 ? 'F1' : `F${String(10 + index)}` },
      until: count === 1 ? 'stack-after' : 'build-after',
    })),
    repoWaits: [],
    unreadable: [],
  }) as never;

const orderOf = async () => {
  if (state === 'held' || state === 'queue-held') return ORDER;
  if (state !== 'task' && state !== 'task-more') return undefined;
  const read = await readMergeOrder(
    { mergeGate: async () => taskGate(state === 'task' ? 1 : 32) },
    { owner: 'octo-fake', name: 'zinc-demo' },
    13,
  );
  return read === undefined ? undefined : { waitsOn: read.waitsOn, words: read.words };
};

const client: PullsClient = {
  call: (async (route: string) => {
    if (route.endsWith('/poster')) return { id: 'github-4242', login: 'octo-fake' };
    if (route.endsWith('/merge-state')) {
      const order = await orderOf();
      return {
        queue: { enabled: state === 'queue-held' },
        approval: { decision: 'approved', viewerIsAuthor: false, canBypass: false },
        ...(order === undefined ? {} : { order }),
        fetchedAt: '2026-12-19T00:00:00.000Z',
      };
    }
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
