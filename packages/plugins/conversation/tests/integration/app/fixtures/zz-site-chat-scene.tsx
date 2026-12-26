/** THROWAWAY (never merged): the REAL chat Transcript with made-up data, for the website. ?piece=chart|card */
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { conversationEntries, type ChatLogRow } from '../../../../app/chat/conversation-rows.ts';
import { chatReferenceSurface } from '../../../../app/chat/reference-surface.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { FENCE, fixRows, params, text } from './zz-site-common.tsx';

const DAEMON = 'daemon-site';
const SESSION = 'mvsite00-5e7d0b1e';
const surface = chatReferenceSurface({ daemonId: DAEMON, ferretId: SESSION });

const CHART = [
  'kind: bar',
  'title: Tokens used this week',
  'x: [Mon, Tue, Wed, Thu, Fri]',
  'y: { label: Thousand tokens, format: number }',
  'stacked: true',
  'series:',
  '  - name: Rex (builder)',
  '    data: [120, 180, 150, 90, 60]',
  '  - name: Nova (reviewer)',
  '    data: [30, 45, 60, 55, 40]',
  '  - name: Kai (lead)',
  '    data: [20, 25, 20, 30, 25]',
].join('\n');

const FLOW =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 96" font-family="Helvetica, Arial, sans-serif" font-size="14">' +
  '<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#5b6478"/></marker></defs>' +
  '<rect x="8" y="22" width="108" height="52" rx="10" fill="#2b5cff"/><text x="62" y="53" text-anchor="middle" fill="#fff" font-weight="600">Kai plans</text>' +
  '<rect x="156" y="22" width="108" height="52" rx="10" fill="#7a3df0"/><text x="210" y="53" text-anchor="middle" fill="#fff" font-weight="600">Rex builds</text>' +
  '<rect x="304" y="22" width="108" height="52" rx="10" fill="#0f9d6c"/><text x="358" y="53" text-anchor="middle" fill="#fff" font-weight="600">Nova checks</text>' +
  '<path d="M118 48H152" stroke="#5b6478" stroke-width="2.5" marker-end="url(#a)"/><path d="M266 48H300" stroke="#5b6478" stroke-width="2.5" marker-end="url(#a)"/>' +
  '</svg>';

const chartRows: readonly ChatLogRow[] = [
  text(1, 'user', 'How did the three of you spend tokens this week?'),
  text(
    2,
    'assistant',
    [
      'Rex built most of it, and Nova\u2019s reviews stayed small. Here is the week:',
      '',
      `${FENCE}fy-render`,
      'type: chart',
      'alt: Stacked bars of tokens used per day by Rex, Nova and Kai',
      '---',
      CHART,
      FENCE,
      '',
      'And the way we passed the work along:',
      '',
      `${FENCE}fy-render`,
      'type: svg',
      'alt: Kai plans, Rex builds, Nova checks',
      '---',
      FLOW,
      FENCE,
    ].join('\n'),
  ),
];

const cardRows: readonly ChatLogRow[] = [
  text(1, 'user', 'The login form lets people submit an empty email. Can you fix it?'),
  text(2, 'assistant', 'Found it: the check runs after the request is sent. I will move it before.'),
  ...fixRows(3),
  text(7, 'assistant', 'Done. An empty email now shows the error and sends nothing. The login tests pass.'),
];

const piece = params.get('piece') ?? 'chart';
const entries = conversationEntries(piece === 'card' ? cardRows : chartRows);

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="scene-chat">
    <ReferenceSurfaceProvider surface={surface}>
      <Transcript agentName="Kai" daemonId={DAEMON} entries={entries} sessionId={SESSION} />
    </ReferenceSurfaceProvider>
  </div>,
);
