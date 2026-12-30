/**
 * The browser entry for the owner's reply card in the chat (agenda-message.tsx): the REAL `OwnerReplyCards` inside the chat's own
 * owner bubble (`.fy-message-user`, the chat's stylesheet), over made-up replies. A layout check, not the render check on a real daemon.
 *
 *   ?state=pressed   a choice pressed, no words           ?state=words   words only, the choices read as asked
 *   ?state=both      a choice pressed and words           ?state=many    nine choices, one pressed, folded
 *   ?state=nomatch   nine choices, nothing pressed        ?state=nothing words about a permission: nothing was answered
 *   ?state=form      a form with two questions            ?state=burst   two replies in one message
 *   ?state=old       an old message: no question, no choices
 *   ?state=long      long choices, one pressed
 *   ?state=wrote     words about an item with choices that answer nothing ("Wrote about")
 *   ?state=twenty    a long title, a long choice and words of twenty lines
 *   ?theme=studio-light|studio-dark|watercolour-light|watercolour-dark (with ?style=paint for the Paint theme)
 */
import type { OwnerReply, OwnerReplyPart } from '@ferretry/core-asks/contract/v2';
import { createRoot } from 'react-dom/client';
import { OwnerReplyCards } from '../../../../app/components/agenda-message.tsx';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.theme = theme;
const style = params.get('style');
if (style !== null) {
  document.documentElement.dataset.style = style;
  document.documentElement.dataset.palette = theme.slice(0, theme.lastIndexOf('-'));
}
const state = params.get('state') ?? 'both';

const beds = ['Roses', 'Ferns', 'Both, half a can each', 'Neither'] as const;
const asked = (picked: string | undefined, labels: readonly string[] = beds, more?: number) => ({
  question: 'Which bed shall I water first?',
  choices: labels.map(label => (label === picked ? { label, picked: true as const } : { label })),
  ...(more === undefined ? {} : { more }),
});
const nine = [
  'Roses',
  'Ferns',
  'Tulips',
  'Herbs',
  'The front row',
  'The back row',
  'Both beds',
  'Neither',
  'Ask me later',
];
const longOnes = [
  'Water the ferns first, then the roses, and leave the tulips until the evening round',
  'Water everything half a can each and come back to it after the rain has stopped',
  'Leave the garden alone today',
];

const part = (over: Partial<OwnerReplyPart> & Record<string, unknown>): OwnerReplyPart =>
  ({ kind: 'answer', items: [{ id: 'A5', title: 'Which bed first' }], words: '', ...over }) as OwnerReplyPart;

const PARTS: Record<string, readonly OwnerReplyPart[]> = {
  pressed: [part({ choice: 'Ferns', asked: [asked('Ferns')] })],
  words: [
    part({ kind: 're', act: 'clarify', words: 'Only the front row, and not before noon.', asked: [asked(undefined)] }),
  ],
  both: [part({ choice: 'Ferns', words: 'but only the front row', asked: [asked('Ferns')] })],
  many: [part({ choice: 'Ferns', words: 'but only the front row', asked: [asked('Ferns', nine, 3)] })],
  nomatch: [part({ kind: 're', words: 'Water whichever is driest.', asked: [asked(undefined, nine, 3)] })],
  nothing: [
    part({
      kind: 're',
      items: [{ id: 'A6', title: 'Run the watering script' }],
      words: 'Yes, but only on the front row.',
      asked: [
        { question: 'May I run the script in the garden folder?', choices: [{ label: 'Allow' }, { label: 'Not now' }] },
      ],
      nothingAnswered: true,
      needsPress: true,
    }),
  ],
  form: [
    part({
      kind: 'answer',
      items: [{ id: 'A7', title: 'Plan the planting' }],
      words: '1. Ferns\n2. After the frost',
      asked: [
        asked('Ferns'),
        {
          question: 'When shall I start?',
          choices: [{ label: 'Today' }, { label: 'After the frost', picked: true }, { label: 'Next month' }],
        },
      ],
    }),
  ],
  burst: [
    part({ choice: 'Ferns', asked: [asked('Ferns')] }),
    part({
      items: [{ id: 'A8', title: 'Pick a path colour' }],
      choice: 'Grey',
      asked: [{ question: 'Which colour?', choices: [{ label: 'Grey', picked: true }, { label: 'Sand' }] }],
    }),
  ],
  wrote: [
    part({
      kind: 're',
      words: 'Only the front row, and not before noon.',
      asked: [asked(undefined)],
      nothingAnswered: true,
    }),
  ],
  twenty: [
    part({
      choice: longOnes[0] as string,
      items: [{ id: 'A5', title: 'Which bed of the whole garden shall I water first when the can is only half full' }],
      words: Array.from(
        { length: 20 },
        (_, at) => `Line ${at + 1}: the front row first, then whatever is driest.`,
      ).join('\n'),
      asked: [asked(longOnes[0], longOnes)],
    }),
  ],
  old: [part({ choice: 'Ferns', words: 'but only the front row' })],
  long: [part({ choice: longOnes[1] as string, asked: [asked(longOnes[1], longOnes)] })],
};

const reply: OwnerReply = { parts: PARTS[state] ?? PARTS.both ?? [] };
const text =
  'The owner answered ^A5 (Which bed first): chose\nFerns (ferns)\nbut only the front row\n\nWhat you asked: Which bed shall I water first?';

createRoot(document.getElementById('root') as HTMLElement).render(
  <main style={{ padding: 12 }}>
    <article className="fy-message fy-message-user" data-transcript-kind="user">
      <OwnerReplyCards reply={reply} text={text} titleOf={() => undefined} />
      {/* The chat's own foot (conversation's MessageFooter, markup for markup): a quiet time on a button, never a bare span. */}
      <div className="fy-receipt-line" data-message-footer="" data-side="own">
        <button aria-label="Sent 9:12 PM" className="fy-receipt" type="button">
          <time aria-hidden="true">9:12 PM</time>
        </button>
      </div>
    </article>
  </main>,
);
