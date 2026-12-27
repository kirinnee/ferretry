/** THROWAWAY (bastian): ten messages of the chat at rest, to measure and look at. Made-up words only. */
import { createRoot } from 'react-dom/client';
import { ScreenHrefProvider } from '@ferretry/app';
import { OwnerReplyCards } from '../../../../../agenda/app/components/agenda-message.tsx';
import { MessageFooter } from '../../../../app/chat/send-receipt.tsx';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { readOwnerReply, deliveryText } from '@ferretry/core-asks/contract/v2';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-dark';
const AT = Date.UTC(2026, 11, 26, 20, 0, 0);
const LONG = 'The checks on the teapot lid ran twice and the second run came back green, but the first one failed on the spout width, so please look at both logs before we call this done. I also moved the handle notes into the shared file and left a short list of what is still open for the morning.';

const peer = (id: string, text: string, extra: Partial<NonNullable<TranscriptEntry['peer']>> = {}): TranscriptEntry => ({
  id, kind: 'user', text, at: AT, peer: { name: 'nadia', kind: 'message', replyExpected: false, note: '', ...extra },
});
const sent = (id: string, state: string, body: string, extra: Record<string, unknown> = {}): TranscriptEntry => ({
  id, kind: 'tool', text: 'sent', at: AT,
  tools: [{ key: id, use: { name: 'Bash', input: { command: 'fy send tanna "x"' } }, result: { text: 'ok' } }],
  sent: { to: 'tanna', body, ask: false, state, ...extra },
} as unknown as TranscriptEntry);

type Rec = { kind: 'delivered' | 'queued' | 'unconfirmed'; name: string; detail: string; chip?: string };
const answer = (text: string, receipt: Rec) => {
  const reply = readOwnerReply(text);
  if (reply === undefined) throw new Error('not a reply');
  return { text, receipt, reply };
};
const A1 = answer(deliveryText('^A2', 'Which colour for the teapot lid?', { effect: 'choose', choice: 'Blue', text: 'Matches the spout, and the handle can stay as it is.' }, 'host'), { kind: 'delivered', name: 'Delivered', detail: 'the machine took it' });
const A2 = answer(deliveryText('^A3', 'Ship the lid today?', { effect: 'approve', text: 'Fine.' }, 'host'), { kind: 'queued', name: 'Queued', detail: 'it reads this when its current turn ends, after the check it is running and before the next brief', chip: 'it reads this when its current turn ends, after the check it is running' });
const A3 = answer(deliveryText('^A4', 'Pick a size', { effect: 'choose', choice: 'Large' }, 'host'), { kind: 'unconfirmed', name: 'Not sure this arrived', detail: 'Look at the item before you try again.', chip: 'Not sure this arrived' });
const A4 = answer('^A6 Go with the blue one, please.', { kind: 'delivered', name: 'Delivered', detail: 'the machine took it' });

function Answer({ a }: { a: ReturnType<typeof answer> }) {
  return (
    <article className="fy-message fy-message-user" data-transcript-density="message" data-transcript-turn="true">
      <span className="sr-only">You said:</span>
      <OwnerReplyCards reply={a.reply} text={a.text} titleOf={id => (id === 'A6' ? 'Which colour for the teapot lid?' : undefined)} />
      <MessageFooter clock={{ short: '12:02', full: 'Sat 12:02' } as never} receipt={a.receipt as never} side="own" />
    </article>
  );
}

const own = { own: true as const };
const rows: (TranscriptEntry | ReturnType<typeof answer> | typeof own)[] = [
  peer('p2', 'Short note: the handle notes moved.'),
  peer('p1', LONG, { label: 'blocker', kind: 'question', replyExpected: true }),
  sent('s1', 'delivered', 'Thanks, I will read both logs now.'),
  sent('s2', 'failed', LONG, { reason: 'session not found: tanna' }),
  A1,
  own,
  A3,
];

function Own() {
  return (
    <article className="fy-message fy-message-user" data-transcript-density="message" data-transcript-turn="true">
      <span className="sr-only">You said:</span>
      <p>Please start with the label, then the large lid. Thank you!</p>
      <MessageFooter clock={{ short: '12:05', full: 'Sat 12:05' } as never} receipt={{ kind: 'delivered', name: 'Delivered', detail: 'the machine took it' } as never} side="own" />
    </article>
  );
}

function Scene() {
  return (
    <ScreenHrefProvider href={() => '#'}>
      <div className="fy-transcript-content" id="rows" style={{ margin: '0 auto', maxWidth: 760 }}>
        {rows.map((row, at) => 'own' in row ? <Own key={at} /> : 'reply' in row ? <Answer a={row} key={at} /> : <TranscriptRow entry={row} key={row.id} previous={{ id: 'u', kind: 'user', text: 'x' }} />)}
      </div>
    </ScreenHrefProvider>
  );
}
createRoot(document.getElementById('root') as HTMLElement).render(<Scene />);
