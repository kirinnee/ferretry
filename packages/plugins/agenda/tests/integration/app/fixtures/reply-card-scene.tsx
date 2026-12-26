/**
 * Throwaway scene (never committed to a PR branch): the Board press card among its neighbours, drawn with the chat's own stylesheet over
 * invented words. `?theme=<family>-<mode>`, `?case=commit|commit0`.
 */
import { COMMIT_ORDER, readBoardPress } from '@ferretry/core-asks/contract/v2';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import '../../../../../conversation/app/chat/chat.css';
import { OwnerReplyCards } from '../../../../app/components/agenda-message.tsx';

const params = new URLSearchParams(window.location.search);
const mode = (params.get('theme') ?? 'watercolour-light').endsWith('dark') ? 'dark' : 'light';
const root = document.documentElement;
root.dataset.style = 'paint';
root.dataset.palette = 'watercolour';
root.dataset.mode = mode;
root.dataset.theme = `watercolour-${mode}`;
const kind = params.get('case') ?? 'commit';

const texts: Record<string, string> = {
  commit: `The owner pressed "Commit it" on the result of &F7 and wrote: Only the outside, please.. ${COMMIT_ORDER} Then tell the owner here what you committed.`,
  commit0: `The owner pressed "Commit it" on the result of &F7. ${COMMIT_ORDER} Then tell the owner here what you committed.`,
};
const text = texts[kind] ?? texts.commit ?? '';
const reply = readBoardPress(text);
if (reply === undefined) throw new Error('the scene text is not a press');

createRoot(document.getElementById('root') ?? document.body.appendChild(document.createElement('div'))).render(
  <ReferenceSurfaceProvider surface={{} as never}>
    <main className="fy-transcript-content" style={{ display: 'flex', flexDirection: 'column', padding: 16, maxWidth: 720, margin: '0 auto' }}>
      <article className="fy-message fy-message-assistant" data-transcript-density="message">
        <p>The garden door is painted and the tests are green. I wait for your word to commit.</p>
      </article>
      <article className="fy-message fy-message-user" data-transcript-density="message" data-transcript-turn="true" data-transcript-after="message">
        <p>Looks right, thank you.</p>
        <div className="fy-receipt-line" data-message-footer="" data-side="own"><span>10:41 AM</span></div>
      </article>
      <article className="fy-message fy-message-user" data-board-press="" data-transcript-density="chrome" data-transcript-after="message" data-transcript-kind="user">
        <OwnerReplyCards reply={reply} text={text} titleOf={() => undefined} />
        <div className="fy-receipt-line" data-message-footer="" data-side="own"><span>10:42 AM</span></div>
      </article>
      <article className="fy-message fy-message-assistant" data-transcript-density="message" data-transcript-turn="true" data-transcript-after="chrome">
        <p>Committed: one change on the garden door, the rest left alone.</p>
      </article>
    </main>
  </ReferenceSurfaceProvider>,
);
