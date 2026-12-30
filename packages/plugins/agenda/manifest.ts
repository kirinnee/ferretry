import { definePlugin } from '@ferretry/kernel/manifest';
import {
  AGENDA_CONFIG,
  AgendaPort,
  BUZZES,
  MODES,
  NOTICES,
  NUDGES,
  REST_NUDGES,
  SEEN,
  WAITS,
} from './contract/index.ts';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { AccessPort, BoardTasksPort } from './contract/others.ts';
import { ConnectionsPort } from '@ferretry/plugin-connections/contract';
import { ConversationPort } from '@ferretry/plugin-conversation/contract';
import actions, { data, hooks, ui } from './manifest/generated/actions.ts';

/**
 * Agenda (§2.3): your list of asks and notices, grouped, with buzzes to your phone. The asks themselves are Asks'
 * (core); this is the view, the tabs, the modes and the buzz policy, and the daemon's own agenda.
 *
 * This file is the hand-written shell: identity, what the plugin needs, provides and uses, and its state. Everything it
 * declares to the outside (routes, verbs, app actions, screens, panels, the settings tab, the hooks it takes, the events
 * it publishes and subscribes to) is one feature's fragment under `manifest/actions/NN-<feature>.actions.ts`, merged in
 * file-name order by `manifest/generated/actions.ts`: a feature is a new fragment and this file is not edited. The
 * number prefix is the order, which the package's contract hash covers.
 *
 * Ownership calls (skeletons-work):
 *  - The per-ferret item routes (`/v1/ferrets/:ferretId/agenda…`: raise, patch, reply, versions, conversation, seen) are
 *    ASKS', not declared here: answering is a security act (§2.2). The item verbs (`fy agenda add|put|done|…`) are
 *    Asks' too, and `fy ask` is the shell's own list-and-answer for the owner when Agenda is off. Agenda also keeps
 *    `fy notify` (it raises a notice through the Asks port) and the owner-only views.
 *  - The push SUBSCRIPTION routes (`/v1/push/subscriptions`, `/vapid`) are ACCESS': `push.json` and `push-keys.json` are
 *    Access state (§9.2). `POST /v1/push/seen` is Agenda's (DECISIONS-1 #4: it is about an ask the owner opened). Agenda
 *    sends a buzz through Access's port (`uses`).
 *  - `GET|PATCH /v1/ferrets/:ferretId/agenda-mode` is Agenda's (ports/agenda.md lists session/agenda-mode with it).
 */
export default definePlugin({
  id: 'agenda',
  title: 'Agenda',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view', 'command', 'instruction'],
  words: [
    { word: 'agenda', means: 'your list of asks and notices', insteadOf: ['attention'] },
    { word: 'buzz', means: 'a push to your phone', insteadOf: ['ping'] },
  ],

  needs: { asks: AsksPortV2, ferrets: FerretsPort },
  // Conversation (optional; lead ruling 2026-11-07): Off, nothing asks Agenda for the composer's `!` menu.
  // Connections (optional): the Inbox reads the device's link mode (`linkModePort`) to read the roll-up only on a slow link.
  // Board (optional): whether the task or the pull request an item waits for has come; Off, nothing of either is offered.
  uses: { access: AccessPort, board: BoardTasksPort, conversation: ConversationPort, connections: ConnectionsPort },
  provides: { agenda: AgendaPort },

  actions,
  ui,

  data: {
    state: [SEEN, BUZZES, MODES, NUDGES, REST_NUDGES, NOTICES, WAITS],
    config: [AGENDA_CONFIG],
    readModels: ['open', 'daemon-agenda', 'mode'],
    ...data,
  },

  hooks,

  // Where the owner reads while this plugin runs; with it off, Asks says it (`instructions/chat.md` there). The first text of all.
  instructions: [{ id: 'agenda', text: 'instructions/agenda.md', when: { role: 'lead', background: false }, order: 0 }],

  doctor: ['agenda-buzz'],
});
