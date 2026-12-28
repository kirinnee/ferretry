/**
 * D7 MEASURING RIG (throwaway, made-up words only): the phone scene's fake machine plus the reads every kind of reference is proved with,
 * so each kind has something real to prove against, and ONE text that names every kind (`WORDS`) put into every place a text is drawn.
 */
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { json } from '../../unit/client/fixtures.ts';
import { answerFor as base, CONVERSATION_ROWS as BASE_ROWS } from './mobile-fake-daemon.ts';

/** Every kind once: an agent, a file, a task, an item, a topic, a project, a skill, a terminal and a page. */
export const WORDS =
  'see :kai then @src/guard.ts:12 and task &F12 and item ^A60 and topic #T40 and project +docs-hub and skill /babysit-pr and %terminal:dev and %browser:app now';

/** Under 140 characters, for the summary a card allows. */
export const SHORT_WORDS =
  'see :kai, @src/guard.ts, &F12, ^A60, #T40, +docs-hub, /babysit-pr, %terminal:dev, %browser:app';

const at = new Date(Date.UTC(2026, 11, 26, 18, 0)).toISOString();
const ask = (id: string, title: string, over: Record<string, unknown> = {}) => ({
  id,
  ref: `^${id}`,
  type: 'agenda',
  state: 'open',
  title,
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'ferret', ref: 'zoe' },
  from: 'zoe',
  raisedBy: 'agent',
  at,
  ...over,
});
const ACTION = {
  type: 'choice',
  options: [
    { id: 'a', label: 'Patch the guard', detail: `Smallest change, ${WORDS}.` },
    { id: 'b', label: 'Leave it', detail: 'Nothing changes.' },
  ],
};
const ITEM = {
  id: 'A60',
  etag: 'A60.v1',
  state: 'open',
  waiting: 'owner',
  topic: 'A40',
  action: ACTION,
  agenda: {
    title: `Which fix? ${WORDS}`,
    topic: 'A40',
    premise: `Premise: ${WORDS}.`,
    whereWeAre: `Where we are: ${WORDS}.`,
    context: `Context: ${WORDS}.`,
    links: { tasks: [], artifacts: [] },
    rounds: [{ action: ACTION, after: `After: ${WORDS}.` }],
  },
};
const RESOLVED = {
  id: 'A61',
  etag: 'A61.v2',
  state: 'answered',
  waiting: 'none',
  topic: 'A40',
  action: ACTION,
  agenda: {
    title: 'Which fix, answered',
    topic: 'A40',
    premise: 'Answered one.',
    whereWeAre: 'Done.',
    context: '',
    links: { tasks: [], artifacts: [] },
    rounds: [{ action: ACTION, after: 'x', reply: { type: 'choice', choice: 'a', note: `My note: ${WORDS}.` } }],
  },
};

export const CONVERSATION_ROWS = [
  ...BASE_ROWS,
  { id: 'd7:1', version: { epoch: 1, seq: 90 }, kind: 'assistant-text', text: `Answer: ${WORDS}.`, at },
];

/** The one file of the fake folder. Made up. */
const GUARD = {
  path: 'src/guard.ts',
  size: 330,
  content: [
    "import { unlockedAt } from './unlock.ts';",
    '',
    'const EIGHT_HOURS = 8 * 60 * 60 * 1000;',
    '',
    '/** Whether the unlock is too old to save with. */',
    'export const expired = (now: number): boolean => {',
    '  const saved = unlockedAt();',
    '  if (saved === undefined) return true;',
    '  return now - saved > EIGHT_HOURS;',
    '};',
    '',
    'export const guard = (now: number): string | null =>',
    "  expired(now) ? '/unlock' : null;",
    '',
  ].join('\n'),
};

const refused = (): TransportAnswer => json({ code: 'not_found', error: 'no' }, 404);

export const answerFor = (request: TransportRequest): TransportAnswer | undefined => {
  const route = `${request.method} ${request.path}`;
  if (request.method === 'GET') {
    if (request.path === '/v1/ferrets/zoe/terminals')
      return json({
        sessionId: 'zoe',
        terminals: [
          {
            id: 'a1b2c3d4e5f6',
            sessionId: 'zoe',
            title: 'dev server',
            name: 'dev',
            state: 'running',
            cols: 120,
            rows: 32,
            viewers: 0,
            idleDeadline: new Date(Date.now() + 600_000).toISOString(),
            createdAt: at,
            lastActivityAt: at,
          },
        ],
        limits: { perSession: 8, global: 32, runningGlobal: 1, idleTimeoutSeconds: 600, scrollbackLines: 5000 },
      });
    if (request.path === '/v1/ferrets/zoe/browser') {
      const page = { id: 'page1', url: 'https://example.com/app', title: 'app', name: 'app' };
      return json({
        sessionId: 'zoe',
        state: 'running',
        viewport: { width: 640, height: 480 },
        viewers: 0,
        persistentProfile: true,
        idleTimeoutSeconds: 900,
        capacity: { running: 1, maximum: 3 },
        url: page.url,
        title: page.title,
        pages: [page],
        activePageId: 'page1',
        canGoBack: false,
        canGoForward: false,
        pageState: 'ready',
      });
    }
    if (request.path === '/v1/ferrets/zoe/skills')
      return json({
        harness: 'claude-code',
        skills: [{ name: 'babysit-pr', description: 'Keep a PR green', scope: 'global', origin: 'claude-code' }],
      });
    if (request.path === '/v1/ferrets/zoe/fs')
      return json({
        path: '',
        entries: [
          { name: 'src', type: 'dir' },
          { name: 'guard.ts', type: 'file' },
        ],
      });
    if (request.path === '/v1/ferrets/zoe/fs/file') return json(GUARD);
    if (request.path === '/v1/agenda/open') {
      const answered = base(request);
      const body = answered?.body as
        | { sessions?: { sessionId: string; items: Record<string, unknown>[] }[] }
        | undefined;
      if (body?.sessions !== undefined)
        return json({
          ...body,
          sessions: body.sessions.map(session => ({
            ...session,
            items: session.items.map((item, index) =>
              index === 0 ? { ...item, subject: `Which fix? ${WORDS}`, why: WORDS } : item,
            ),
          })),
        });
    }
    if (request.path === '/v1/board/ids') return json({ ids: ['F12', 'B7', 'F100'] });
    if (request.path === '/v1/agenda/asks/A60')
      return json({ ...ask('A60', `Which fix? ${WORDS}`), why: WORDS, howToResolve: WORDS, version: 1 });
    if (request.path === '/v1/agenda/asks/A61')
      return json({
        ...ask('A61', 'Which fix, answered', { state: 'answered' }),
        why: 'x',
        howToResolve: 'y',
        version: 2,
      });
    if (/^\/v1\/agenda\/asks\/A\d+$/u.test(request.path))
      return json({
        ...ask(request.path.split('/').pop() ?? 'A1', 'Another item'),
        why: 'w',
        howToResolve: 'h',
        version: 1,
      });
    if (/^\/v1\/agenda\/asks\/A6[01]\/tabs$/u.test(request.path))
      return json({
        v: 1,
        entity: 'tabs',
        next: null,
        version: 1,
        indexedAt: at,
        rows: [{ tab: 'Notes', body: `Notes tab: ${WORDS}.` }],
      });
    if (request.path === '/v1/agendas/A60') return json(ITEM);
    if (request.path === '/v1/agendas/A61') return json(RESOLVED);
    if (request.path === '/v1/topics/A40')
      return json({
        id: 'A40',
        etag: 'T40.v1',
        state: 'open',
        lead: 'zoe',
        topic: {
          title: `Fix topic ${WORDS}`,
          premise: `Premise of the topic: ${WORDS}.`,
          context: `Context of the topic: ${WORDS}.`,
          tabs: [{ id: 'notes', title: 'Notes', type: 'notes', body: `Notes tab: ${WORDS}.` }],
          pinned: [],
        },
        agendas: [
          { id: 'A60', title: 'Which fix?', state: 'open', waiting: 'owner', action: 'choice', urgency: 1, at },
        ],
        updatedAt: at,
      });
    if (request.path === '/v1/projects') {
      const answered = base(request);
      const body = answered?.body;
      if (Array.isArray(body))
        return json(
          body.map(project => ({
            ...(project as object),
            handle: String((project as { name: string }).name).toLowerCase(),
          })),
        );
    }
    if (request.path === '/v1/board/tasks/F12') {
      const answered = base(request);
      const body = answered?.body as { card?: Record<string, unknown> } | undefined;
      if (body?.card !== undefined)
        return json({
          ...body,
          // The phone scene's stock card still names the old lanes and a 140-character summary; this one follows the real card (lane `doing`, one
          // `created` step, a summary under 140 characters), so the page can read it at all.
          card: {
            ...body.card,
            laneId: 'doing',
            lane: 'doing',
            badges: [],
            work: { kind: 'make', stage: 'work' },
            summary: SHORT_WORDS,
            history: [{ seq: 1, at, actor: { kind: 'owner' }, type: 'created', laneId: 'new' }],
            progress: { now: `Now: ${WORDS}.`, doneSoFar: `- done: ${WORDS}`, next: `- next: ${WORDS}` },
          },
        });
    }
    if (request.path === '/v1/agenda/asks' && request.query?.cursor === undefined) {
      const answered = base(request);
      const body = answered?.body as { rows?: Record<string, unknown>[] } | undefined;
      if (body?.rows !== undefined)
        return json({
          ...body,
          rows: body.rows.map((row, index) => (index < 3 ? { ...row, title: `Row ${index + 1}: ${WORDS}` } : row)),
        });
    }
  }
  void refused;
  void route;
  return base(request);
};
