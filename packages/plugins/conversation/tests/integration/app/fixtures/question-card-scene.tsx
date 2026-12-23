/**
 * THROWAWAY scene (never in the PR): Conversation's REAL `SessionChatPage` with the asked question's card in the
 * transcript, over fake data.  ?state=open | answered | nocontrol   &theme=studio-light|studio-dark
 */
import { createRoot } from 'react-dom/client';
import { SessionChatPage } from '../../../../app/chat/session-chat-page.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { ferretView } from '../../../support/app/ferret-view.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const state = params.get('state') ?? 'open';
const claude = params.get('shape') === 'claude';
const NOW = Date.parse('2026-12-22T12:00:00.000Z');

const ASKED = [
  {
    header: 'Train 18',
    question: 'Should I merge the train now?',
    options: [
      { label: 'Yes', description: 'Merge it and start the release' },
      { label: 'No', description: 'Hold it until the owner has looked at the checks' },
      { label: 'Only after the review round that is still running has finished and every comment is settled' },
    ],
    multiSelect: false,
  },
];

const entries: readonly TranscriptEntry[] = [
  { id: 'e1', kind: 'user', text: 'Is the train ready?', at: NOW - 600_000 },
  {
    id: 'e2',
    kind: 'assistant',
    label: 'zoe',
    text: 'Checks are green. I need your word before I merge.',
    at: NOW - 500_000,
  },
  {
    id: 'e3',
    kind: 'tool',
    text: 'asked',
    tools: [
      {
        key: 'call-ask-1',
        callId: claude ? 'toolu_01ABC' : 'ask-1',
        use: { name: 'AskUserQuestion', input: { questions: ASKED } },
        ...(state === 'answered' ? { result: { text: '"Should I merge the train now?"="No"' } } : {}),
      },
    ],
  },
];

const pending = {
  toolUseId: claude ? 'pane:3f9a1c2b44d0e7aa:1766448000000' : 'ask-1',
  questions: [
    {
      header: 'Train 18',
      question: 'Should I merge the train now?',
      options: ASKED[0]?.options ?? [],
      multiSelect: false,
    },
  ],
};

(window as unknown as { __calls: string[]; __bodies: unknown[] }).__calls = [];
(window as unknown as { __bodies: unknown[] }).__bodies = [];
const client = {
  call: async (route: string, options?: { body?: unknown }) => {
    (window as unknown as { __calls: string[] }).__calls.push(route);
    if (route.includes('/answer')) (window as unknown as { __bodies: unknown[] }).__bodies.push(options?.body);
    return {};
  },
} as never;

const page = (
  <SessionChatPage
    canControl={state !== 'nocontrol'}
    client={client}
    daemonId="ws"
    entries={entries}
    {...(state === 'answered' ? {} : { question: pending })}
    session={ferretView('zoe', {
      config: { teammate: 'zoe' },
      state: { status: state === 'answered' ? 'working' : 'awaiting_question' },
    })}
  />
);

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column' }}>{page}</div>,
  );
