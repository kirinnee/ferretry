/** THROWAWAY (never merged): the REAL chat Transcript with a REAL fy-render chart in the answer, over MADE-UP data, for the website.
 *  The axis is in MILLION tokens, so the week is bigger than the 3.96M the Pack tree shows for Kai alone. Rex built most of it. */
import { ReferenceSurfaceProvider, swatchAttributes } from '@ferretry/app';
import { InstantSchema } from '@ferretry/std';
import { createRoot } from 'react-dom/client';
import { conversationEntries, type ChatLogRow } from '../../../../app/chat/conversation-rows.ts';
import { chatReferenceSurface } from '../../../../app/chat/reference-surface.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { logRow } from '../../../support/chat-log-rows.ts';

const params = new URLSearchParams(window.location.search);
{
  const name = params.get('theme') ?? 'studio-light';
  const root = document.documentElement;
  const { 'data-style': style, 'data-palette': palette, 'data-mode': mode } = swatchAttributes(name);
  root.setAttribute('data-style', style);
  root.setAttribute('data-palette', palette);
  root.setAttribute('data-mode', mode);
  root.setAttribute('data-theme', name);
}

const DAEMON = 'daemon-site';
const SESSION = 'mvsite00-5e7d0b1e';
const surface = chatReferenceSurface({ daemonId: DAEMON, ferretId: SESSION });
const FENCE = '`'.repeat(3);

// Million tokens per day. Rex 1.2 · Nova 0.3 · Kai 0.4 on Monday (1.9 together); the weeks: Rex 7.6, Kai 4.0, Nova 1.8.
const CHART = [
  'kind: bar',
  'title: Tokens used this week',
  'x: [Mon, Tue, Wed, Thu, Fri]',
  'y: { label: Million tokens, format: number }',
  'stacked: true',
  'series:',
  '  - name: Rex · build',
  '    data: [1.2, 1.7, 1.6, 1.7, 1.6]',
  '  - name: Nova · review',
  '    data: [0.3, 0.4, 0.4, 0.4, 0.3]',
  '  - name: Kai · lead',
  '    data: [0.4, 0.6, 0.8, 1.2, 1.0]',
].join('\n');

const at = (n: number) => InstantSchema.parse(`2026-10-29T10:${String(n).padStart(2, '0')}:00.000Z`);
const row = (n: number, role: 'user' | 'assistant-text', t: string): ChatLogRow => logRow(n, role, t, { at: at(n) });
const rows: readonly ChatLogRow[] = [
  row(1, 'user', 'Where did the tokens go?'),
  row(
    2,
    'assistant-text',
    ['Rex built most of it:', '', `${FENCE}fy-render`, 'type: chart', 'alt: Stacked bars of million tokens used per day by Rex, Nova and Kai', '---', CHART, FENCE].join('\n'),
  ),
];
const entries = conversationEntries(rows);

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="scene-chat" data-shot="">
    <ReferenceSurfaceProvider surface={surface}>
      <Transcript agentName="Kai" daemonId={DAEMON} entries={entries} sessionId={SESSION} />
    </ReferenceSurfaceProvider>
  </div>,
);
