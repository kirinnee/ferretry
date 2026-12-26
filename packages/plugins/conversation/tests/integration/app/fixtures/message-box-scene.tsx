/**
 * The browser entry for "a ferret writes straight on the page": a card of a computer's home page and a chat of two messages, the
 * ferret's and the person's own, on ONE page, so every stylesheet that can reach a message is loaded.
 *
 *   ?style=<look>&palette=<colours>&mode=<light|dark>
 */
import { HomeCard, ReferenceSurfaceProvider } from '@ferretry/app';
import { InstantSchema } from '@ferretry/std';
import { createRoot } from 'react-dom/client';
import { type ChatLogRow, conversationEntries } from '../../../../app/chat/conversation-rows.ts';
import { chatReferenceSurface } from '../../../../app/chat/reference-surface.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { logRow } from '../../../support/chat-log-rows.ts';

const params = new URLSearchParams(window.location.search);
const { dataset } = document.documentElement;
dataset.style = params.get('style') ?? 'paint';
dataset.palette = params.get('palette') ?? 'studio';
dataset.mode = params.get('mode') ?? 'light';
dataset.theme = `${dataset.palette}-${dataset.mode}`;

const DAEMON = 'daemon-message-box';
const SESSION = 'mvmsgbox-5e7d0b1e';
const surface = chatReferenceSurface({ daemonId: DAEMON, ferretId: SESSION });
const row = (at: number, kind: 'user' | 'assistant-text', text: string): ChatLogRow =>
  logRow(at, kind, text, { at: InstantSchema.parse(`2026-10-29T10:00:0${at}.000Z`) });
const entries = conversationEntries([
  row(1, 'user', 'Which train do we take?'),
  row(
    2,
    'assistant-text',
    'The one at 9:40. It is **direct**, and the seats are booked.\n\n- Coach 4\n- Seats 12 and 13',
  ),
]);

createRoot(document.getElementById('root') as HTMLElement).render(
  <>
    <HomeCard title="Ferrets now">
      <p>Two are working.</p>
    </HomeCard>
    <ReferenceSurfaceProvider surface={surface}>
      <Transcript agentName="Janella" daemonId={DAEMON} entries={entries} sessionId={SESSION} />
    </ReferenceSurfaceProvider>
  </>,
);
