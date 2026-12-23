/**
 * The browser entry for an item's spec and cards tabs (`agenda.item-work`): the REAL Board panel over a fake board, made-up words only.
 *
 *   ?theme=<family>-<mode>
 *   ?scene=spec      version 2 after this device read version 1 here: what changed, and the Approve of the task page
 *   ?scene=first     version 2 and nothing read here before
 *   ?scene=newer     version 2 on screen, version 3 arrives a moment later: the line above, the text unchanged, no Approve
 *   ?scene=cards     the task and its children in their lanes
 */

import { WithViewPlace } from '@ferretry/app/testing';
import { createRoot } from 'react-dom/client';
import { specBytes } from '../../../../contract/index.ts';
import { ferretNamer } from '../../../../app/lib/board-present.ts';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../../app/lib/machine.ts';
import { itemWork } from '../../../../app/views/item-work.tsx';
import type { BoardRuntime } from '../../../../app/views/runtime.ts';
import { specState, specTask } from '../../../unit/app/work-detail-support.ts';
import { boardAnswer, boardTask, fakeEnvironment, fakePort, PROJECT, servedBoard } from '../../../unit/app/board-support.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'spec';

const V1 = [
  '# Fast kettle',
  '',
  '## Goal',
  '',
  'Water boils in under two minutes.',
  '',
  '## Lid',
  '',
  'A round lid that stays cool.',
  '',
  '## Handle',
  '',
  'Wood, fixed with two pins.',
  '',
  '## Done when',
  '',
  '1. A litre boils in under two minutes.',
].join('\n');
const V2 = [
  '# Fast kettle',
  '',
  '## Goal',
  '',
  'Water boils in under two minutes.',
  '',
  '## Lid',
  '',
  'A square lid that stays cool and clips shut.',
  '',
  '## Whistle',
  '',
  'A short whistle when the water boils.',
  '',
  '## Done when',
  '',
  '1. A litre boils in under two minutes.',
  '2. The whistle sounds once.',
].join('\n');
const V3 = V2.replace('A short whistle', 'A long whistle');

const withSpec = (version: number, markdown: string) =>
  specTask({ id: 'F1', title: 'Fast kettle', lastTouchedAt: `2026-08-01T09:0${version}:00.000Z` }, {
    spec: { version, bytes: specBytes(markdown), markdown },
  });

const tasks = new Map([
  ['F1', withSpec(2, V2)],
  ['F2', boardTask('F2', { title: 'Square lid', parent: { id: 'F1' }, laneId: 'built', lane: 'built' })],
  ['F3', boardTask('F3', { title: 'Wooden handle', parent: { id: 'F1' }, laneId: 'doing', lane: 'doing' })],
  ['F4', boardTask('F4', { title: 'Whistle', parent: { id: 'F1' }, laneId: 'spec', lane: 'spec' })],
]);
const state = { current: specState({ version: 2 }) as Record<string, unknown> };
const port = fakePort({
  projects: async () => [{ id: PROJECT, name: 'ferretry', path: '/x' }] as never,
  card: async (_daemon, id) => {
    const found = tasks.get(id);
    return found === undefined ? null : { card: found };
  },
  specState: async () => state.current as never,
  approveSpec: async () => ({ ok: true, value: {} }) as never,
  ...servedBoard(async () => boardAnswer([...tasks.values()], { projectId: PROJECT })),
});
const store = new DaemonBoardStore(port, fakeEnvironment());
const Panel = itemWork({ store } as unknown as BoardRuntime, () => ferretNamer(new Map()));

// What this device read before: version 1, for "first" nothing.
if (scene === 'spec' || scene === 'newer')
  localStorage.setItem(
    'fy:board:item-work-spec:scene-machine:F1',
    JSON.stringify({ read: { version: 1, markdown: V1 }, before: null }),
  );

if (scene === 'newer')
  setTimeout(() => {
    tasks.set('F1', withSpec(3, V3));
    state.current = specState({ version: 3 });
    store.noteEvent(THIS_MACHINE.daemonId, { projectId: PROJECT, taskIds: ['F1'] });
  }, 600);

createRoot(document.getElementById('root') as HTMLElement).render(
  <WithViewPlace place={{ daemon: 'scene-machine', machine: 'Scene' } as never}>
    <main className="mx-auto max-w-prose p-4" data-scene-ready="">
      <Panel item="A1" kind={scene === 'cards' ? 'cards' : 'spec'} stamp="s1" subject="A1" task="F1" />
    </main>
  </WithViewPlace>,
);
