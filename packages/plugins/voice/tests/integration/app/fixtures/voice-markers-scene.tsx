/**
 * The voice markers in a chat, drawn with Voice's own parts: the entry message, the exit message, and a person's spoken turns (with and without a
 * cut note), each as chips above their words (`VoiceMarkerBody`, what Voice's `conversation.row-body` panel draws) inside the chat's
 * user bubble class. (The chat's own quiet row for the entry message is Conversation's, and its test is there.) `?before=1`
 * draws the same messages as the raw text the chat used to show. `?style=<studio|neumorphism>&mode=<light|dark>`.
 */
import { createRoot } from 'react-dom/client';
import { formatSpokenTurn } from '@ferretry/plugin-conversation/contract';
import { VOICE_ENTRY_MESSAGE, VOICE_EXIT_MESSAGE } from '../../../../contract/index.ts';
import { VoiceMarkerBody } from '../../../../app/components/voice-markers.tsx';
import '../../../../app/styles.css';

const params = new URLSearchParams(window.location.search);
const html = document.documentElement;
const mode = params.get('mode') === 'dark' ? 'dark' : 'light';
html.dataset.style = params.get('style') ?? 'studio';
html.dataset.palette = 'studio';
html.dataset.mode = mode;
html.dataset.theme = `studio-${mode}`;
const before = params.get('before') === '1';

const cut = '[cut after: "…use the old name, and then"]';
const MESSAGES = [
  VOICE_ENTRY_MESSAGE,
  formatSpokenTurn('check the logs for the failing build'),
  formatSpokenTurn('stop, use the other folder instead', cut),
  VOICE_EXIT_MESSAGE,
];

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="scene-chat">
    <div className="fy-transcript-shell" data-scene-spoken="">
      {MESSAGES.map(text => (
        <article className="fy-message fy-message-user" data-transcript-kind="user" key={text}>
          {before ? <p>{text}</p> : <VoiceMarkerBody fallback={<p>{text}</p>} text={text} />}
        </article>
      ))}
    </div>
  </div>,
);
