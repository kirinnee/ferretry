/**
 * The browser entry for "Work text is Durian hypermedia": the REAL task detail (a spec with a table, a `&F4` reference and a
 * fence) and an agenda tab (`WorkDocument`, a rewritten body with "changed since you last read it", in a surface that lends
 * the chat's fence door) over the registry's real halves, so Conversation's Durian view draws them as it draws the chat.
 *
 *   ?theme=<family>-<mode>
 *   ?scene=task|agenda      what to draw
 *   ?changed=1              the agenda tab was read before and has since been rewritten
 */

import { ReferenceSurfaceProvider, WorkDocument } from '@ferretry/app';
import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import { BoardDetail } from '../../../../app/views/detail/board-detail.tsx';
import { ferretNamer } from '../../../../app/lib/board-present.ts';
import { boardTask, fakeEnvironment, fakePort, laneSetFor, laptop } from '../../../unit/app/board-support.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const SPEC = [
  '## What changes',
  '',
  'The CI summary lists **every cache hit and miss**, per job. See &F4 for the cache key.',
  '',
  '| Job | Hits | Misses |',
  '| --- | --- | --- |',
  '| build | 41 | 3 |',
  '| test | 120 | 18 |',
  '',
  '```terminal',
  '$ fy board show F3',
  'F3  Rich CI cache summary  plan',
  '```',
  '',
  '```fy-render',
  '{"kind":"svg"}',
  '```',
].join('\n');

const OLD_TAB = 'The plan is **per-job caches**.\n\n- one cache per job';
const NEW_TAB = [
  'The plan is **one shared cache**.',
  '',
  '| Option | Cost |',
  '| --- | --- |',
  '| per job | 3 min |',
  '| shared | 1 min |',
  '',
  'See &F4.',
  '',
  '```fy-render',
  '{"kind":"svg"}',
  '```',
].join('\n');

const tasks = [
  boardTask('F3', {
    title: 'Rich CI cache summary',
    laneId: 'plan',
    brief: SPEC,
    terms: [{ term: 'cache', meaning: 'Saved build output that a later run reuses.' }],
  }),
  boardTask('F4'),
];
const store = new DaemonBoardStore(
  fakePort({
    card: async (_daemon, id) => {
      const found = tasks.find(entry => entry.id === id);
      return found === undefined ? null : { card: found, laneSet: laneSetFor() };
    },
    ids: async () => ['F3', 'F4'],
  }),
  fakeEnvironment(),
);

if (params.get('changed') === '1')
  window.localStorage.setItem(
    'fy-work-last-read-v1',
    JSON.stringify({ 'scene-machine:agenda:A1:why': { text: OLD_TAB, at: 1 } }),
  );

const phone = window.innerWidth < 700;
const scene = params.get('scene') ?? 'task';

createRoot(document.getElementById('root') as HTMLElement).render(
  <WithRegisteredSurfaces>
    {scene === 'task' ? (
      <BoardDetail
        inline
        machine={{ connection: laptop, name: 'Laptop' }}
        names={ferretNamer(new Map())}
        now={Date.parse('2026-08-01T12:00:00.000Z')}
        onClose={() => undefined}
        onNavigate={() => undefined}
        phone={phone}
        projectName={id => id}
        siblings={[]}
        store={store}
        taskId="F3"
      />
    ) : (
      <main className="mx-auto max-w-prose p-4">
        {/* The chat's door is lent here on purpose: Work text must draw the fence as code whatever surface it sits in. */}
        <ReferenceSurfaceProvider
          surface={{
            fences: { draw: () => <div data-door-drawn="">a chat illustration</div> },
            taskReferenceResolver: id => id === 'F4',
            onTaskOpen: () => undefined,
          }}
        >
          <WorkDocument docKey="agenda:A1:why" text={NEW_TAB} />
        </ReferenceSurfaceProvider>
      </main>
    )}
  </WithRegisteredSurfaces>,
);
