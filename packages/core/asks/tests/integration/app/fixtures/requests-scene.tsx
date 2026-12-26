/**
 * The browser entry for the Requests page: the REAL `RequestsScreen` over made-up Requests (the unit tests' own fixtures), the design
 * system and the real stylesheets. No card kind is registered here, so with the Agenda OFF a row has no "Open" (in the product each
 * of these has its card on top). A layout check on a scripted machine, not the render check on a real daemon.
 *
 *   ?agenda=on|off   the Agenda is on (the page is Requests alone) or off (the Requests stand on top of the page that was)
 *   ?cards=1         a card kind is registered for the open Requests (as in the product), so each has its Open with the Agenda off too
 *   ?empty=1         nothing waits
 *   ?later=1         two Requests are parked on Later (the closed group)
 *   ?ended=1         two Requests ended or were answered lately
 *   ?theme=studio-light|studio-dark
 */
import { WithAppHooks, noteClientDaemon } from '@ferretry/app/testing/settings-shell';
import { type RequestKind, useRegisterRequestKind } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { RequestsScreen } from '../../../../app/features/requests/requests-screen.tsx';
import { KINDS, requestRow, rowsWorld } from '../../../unit/app/request-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const agendaOn = params.get('agenda') === 'on';
/** The hook the Agenda provides when it is installed: the page asks only whether anyone gives it. */
const AGENDA_ON = {
  'ferrets.needs-you': { subscribe: () => () => undefined, watch: () => () => undefined, needing: () => new Map() },
};

const NOW = Date.now();
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const tomorrow = new Date(NOW + 20 * 3_600_000).toISOString();

const open =
  params.get('empty') === '1' ? [] : Object.values(KINDS).map((row, at) => ({ ...row, at: ago(5 + at * 11) }));
const later =
  params.get('later') === '1'
    ? [
        requestRow('A31', {
          title: 'Approve the sign-in on your phone',
          waiting: 'snoozed',
          snoozedUntil: tomorrow,
          raiser: 'accounts',
        }),
        requestRow('A32', {
          title: 'The login for Another Cloud ended, and a long sentence says what to do about it next',
          waiting: 'snoozed',
          snoozedUntil: tomorrow,
          raiser: 'logins',
        }),
      ]
    : [];
const ended =
  params.get('ended') === '1'
    ? [
        requestRow('A41', {
          title: 'Enter the code for the earlier deploy',
          type: 'input',
          state: 'answered',
          at: ago(300),
        }),
        requestRow('A42', { title: 'The device code ran out', state: 'dismissed', at: ago(900) }),
      ]
    : [];

// The scene's page clips to the window; a picture of the whole page lets it grow.
const grow = document.createElement('style');
grow.textContent =
  'html, body, #root { height: auto !important; min-height: 0 !important; overflow: visible !important; }';
document.head.append(grow);

// One ferret raised the command to allow: the page names it (the Agenda-off page would read its board, which this scene has none of).
const ferrets = agendaOn ? [{ id: 'ferret-1', name: 'ms-98' }] : [];
const world = rowsWorld({ open, later, ended }, undefined, ferrets);
noteClientDaemon(world.client, 'scene');

const cardKind: RequestKind = {
  list: async () =>
    open.map((row, rank) => ({
      key: row.id,
      ask: row.id,
      pending: true,
      rank,
      raisedAt: row.at,
      title: row.title,
      render: () => null,
    })),
};
function Cards() {
  useRegisterRequestKind('scene', 'scene-cards', cardKind);
  return null;
}

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <WithAppHooks provided={agendaOn ? AGENDA_ON : {}}>
      {params.get('cards') === '1' ? <Cards /> : null}
      <RequestsScreen client={world.client} daemon="scene" />
    </WithAppHooks>,
  );
