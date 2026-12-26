/** THROWAWAY (website pictures, ROUND 2): the REAL AskCard of a permission ask (the agenda card that waits for Approve or Deny), made-up data. */
import { createRoot } from 'react-dom/client';
import type { AgendaItem } from '../../../../contract/index.ts';
import { AskCard } from '../../../../app/features/asks/ask-card.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
// a made-up clock time today, 10:02 (the card prints only the time, never a date)
const since = new Date();
since.setHours(10, 2, 0, 0);
const item = {
  id: 'ask-71',
  raisedBy: 'agent',
  raisedBySession: 'kai4x9',
  raisedByName: 'Kai',
  kind: 'permission',
  subject: 'Publish the shop fix to main',
  why: 'The fix for the empty-email bug is done and reviewed. Pushing to main cannot be taken back, so Kai waits for your OK.',
  ask: { kind: 'permission' },
  waitingSince: since.toISOString(),
} as unknown as AgendaItem;
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(
  <div data-piece style={{ width: 390 }}>
    <AskCard
      ask={{ ferret: { id: 'kai4x9', name: 'Kai' }, item }}
      answer={async () => undefined}
      // the real list draws the ferret's name as a link with these classes (waiting-screen.tsx)
      ferretLink={
        <a className="min-w-0 break-words font-semibold text-fg underline" href="#kai" onClick={event => event.preventDefault()}>
          Kai
        </a>
      }
    />
  </div>,
);
