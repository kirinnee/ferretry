/**
 * Throwaway scene (never committed to a PR branch): the reply card inside the chat's own bubble, over invented words.
 * `?theme=<family>-<mode>`, `?case=plain|chosen|batch|long`.
 */
import { COMMIT_ORDER, deliveryText, readBoardPress, readOwnerReply } from '@ferretry/core-asks/contract/v2';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { OwnerReplyCards } from '../../../../app/components/agenda-message.tsx';

const params = new URLSearchParams(window.location.search);
const mode = (params.get('theme') ?? 'watercolour-light').endsWith('dark') ? 'dark' : 'light';
const root = document.documentElement;
root.dataset.style = 'paint';
root.dataset.palette = 'watercolour';
root.dataset.mode = mode;
root.dataset.theme = `watercolour-${mode}`;
const kind = params.get('case') ?? 'plain';

const TITLE = 'Lantern beside the pond';
const texts: Record<string, string> = {
  plain: '^A57 Yes, but on the left side. Ask Mia where the stones may lie.',
  chosen: deliveryText('^A12', 'Which colour for the garden door?', { effect: 'choose', choice: 'Green', text: 'Only the outside, not the frame.' }, 'host'),
  batch: [
    deliveryText('^A12', 'Which colour for the garden door?', { effect: 'choose', choice: 'Green' }, 'host'),
    deliveryText('^A13', TITLE, { effect: 'clarify', text: 'Yes, but on the left side.' }, 'host'),
  ].join('\n\n'),
  title80: deliveryText('^A31', 'Which of the three long garden door colours should the painter use for the front and the back?', { effect: 'choose', choice: 'option-1' }, 'host', undefined, undefined, '500 dollars for the paint and the work'),
  commit: `The owner pressed "Commit it" on the result of &F7 and wrote: Only the outside, please.. ${COMMIT_ORDER} Then tell the owner here what you committed.`,
  commit0: `The owner pressed "Commit it" on the result of &F7. ${COMMIT_ORDER} Then tell the owner here what you committed.`,
  approve: deliveryText('^A40', 'Merge the garden branch?', { effect: 'choose', choice: 'yes' }, 'host', undefined, undefined, 'Approve'),
  old: deliveryText('^A31', 'Which budget for the shed?', { effect: 'choose', choice: 'option-1' }, 'host'),
  long: `^A57 ${'Yes, but on the left side, and please ask Mia where the stones may lie before the first frost. '.repeat(6)}`,
};
const text = texts[kind] ?? texts.plain ?? '';
const reply = kind.startsWith('commit') ? readBoardPress(text) : readOwnerReply(text);
if (reply === undefined) throw new Error('the scene text is not a reply');

const surface = {};
createRoot(document.getElementById('root') ?? document.body.appendChild(document.createElement('div'))).render(
  <ReferenceSurfaceProvider surface={surface as never}>
    <main style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: 16, maxWidth: 720, margin: '0 auto' }}>
      <article className="fy-message fy-message-assistant">
        <p>Pumpkin it is. I buy two on Saturday: one for the soup, one for the porch.</p>
      </article>
      <article className="fy-message fy-message-user" data-transcript-kind="user">
        <OwnerReplyCards reply={reply} text={text} titleOf={id => (id === 'A57' || id === 'A13' ? TITLE : undefined)} />
      </article>
      <article className="fy-message fy-message-assistant">
        <p>I ask Mia tonight and put it on the left side.</p>
      </article>
    </main>
  </ReferenceSurfaceProvider>,
);
