/**
 * The browser entry for "Work text is Durian hypermedia": the REAL task detail (a spec with a table, a `&F4` reference and a
 * fence) and an agenda tab (`WorkProse`, in a surface that lends the chat's fence door) over the registry's real halves, so
 * Conversation's Durian view draws them as it draws the chat.
 *
 *   ?theme=<family>-<mode>
 *   ?scene=task|agenda      what to draw
 *   ?brief=newlines         the task's brief is a line and 25 blank lines before a table: the plain stand-in is far taller than the document
 *   ?brief=wrap             the brief is one long paragraph whose last line holds a term: it wraps to another height on another width
 *   /d/<machine>/…          a card's way back, on the pages a card is opened from (`way-back-scene.tsx`)
 *   ?term=long              the glossary also holds a valid 70-character term (a hash), used in the brief and in the Terms table
 */

import { ReferenceSurfaceProvider, WorkProse } from '@ferretry/app';
import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import { BoardDetail } from '../../../../app/views/detail/board-detail.tsx';
import { ferretNamer } from '../../../../app/lib/board-present.ts';
import { boardTask, fakeEnvironment, fakePort, laptop } from '../../../unit/app/board-support.ts';
import { WayBackScene } from './way-back-scene.tsx';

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

/** A plain text much taller than the document it becomes: the stand-in must never push the page past the height remembered. */
const NEWLINES = `Guide${'\n'.repeat(25)}| Item | Value |\n| --- | --- |\n| A | B |`;

/** One paragraph that wraps to a different number of lines on a portrait phone and a landscape one, its last line holding a term. */
const WRAP = `${'A plain sentence in the brief that will wrap to a different number of lines on a portrait phone. '.repeat(22)}Final line: cache.`;

/** A valid term made of one long word: it must wrap where it sits (in the prose, the tip and the Terms table), never widen the page. */
const LONG_TERM = `sha256${'f'.repeat(64)}`;

const TAB = [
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

const briefOf = (kind: string | null, long: boolean): string => {
  const base = kind === 'newlines' ? NEWLINES : kind === 'wrap' ? WRAP : SPEC;
  return long ? `${base}\n\nPinned at ${LONG_TERM}.` : base;
};

const tasks = [
  boardTask('F3', {
    title: 'Rich CI cache summary',
    laneId: 'spec',
    lane: 'spec',
    brief: briefOf(params.get('brief'), params.get('term') === 'long'),
    terms: [
      { term: 'cache', meaning: 'Saved build output that a later run reuses.' },
      ...(params.get('term') === 'long' ? [{ term: LONG_TERM, meaning: 'The pinned build output.' }] : []),
    ],
  }),
  boardTask('F4'),
];
const store = new DaemonBoardStore(
  fakePort({
    card: async (_daemon, id) => {
      const found = tasks.find(entry => entry.id === id);
      return found === undefined ? null : { card: found };
    },
    ids: async () => ['F3', 'F4'],
  }),
  fakeEnvironment(),
);

const phone = window.innerWidth < 700;
const scene = params.get('scene') ?? 'task';

const root = createRoot(document.getElementById('root') as HTMLElement);
if (window.location.pathname.startsWith('/d/')) root.render(<WayBackScene />);
else
  root.render(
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
            <WorkProse docKey="agenda:A1:why" text={TAB} />
          </ReferenceSurfaceProvider>
        </main>
      )}
    </WithRegisteredSurfaces>,
  );
