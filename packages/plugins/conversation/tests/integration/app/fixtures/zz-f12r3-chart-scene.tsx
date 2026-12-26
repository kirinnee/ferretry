/** THROWAWAY (never merged): the REAL chat Transcript with a REAL fy-render chart in the answer, over MADE-UP data, for the website.
 *  ROUND 3: the story day is Thursday Oct 29, so the week so far is Mon to Thu: four bars, no Fri.
 *  The axis is in MILLION tokens. The four days add up to what the five days added up to in round 2, so nothing else on the page changes:
 *  Rex 7.6, Nova 1.8, Kai 4.0 (Kai's own card on the Pack page says 3.96M). Rex built most of it. */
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

// Million tokens per day, Mon Oct 26 to Thu Oct 29. Mon: Rex 1.9 + Nova 0.4 + Kai 0.6 = 2.9. Days: Rex 1.9, 2.1, 1.8, 1.8 (7.6);
// Nova 0.4, 0.5, 0.5, 0.4 (1.8); Kai 0.6, 1.0, 1.2, 1.2 (4.0).
const CHART = [
  'kind: bar',
  'title: Tokens used this week',
  'x: [Mon, Tue, Wed, Thu]',
  'y: { label: Million tokens, format: number }',
  'stacked: true',
  'series:',
  '  - name: Rex · build',
  '    data: [1.9, 2.1, 1.8, 1.8]',
  '  - name: Nova · review',
  '    data: [0.4, 0.5, 0.5, 0.4]',
  '  - name: Kai · lead',
  '    data: [0.6, 1.0, 1.2, 1.2]',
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
