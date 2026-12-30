import { GatePort } from '@ferretry/core-gate/contract';
import { SyncObjects } from '@ferretry/kernel/contract';
import { definePlugin, route } from '@ferretry/kernel/manifest';
import { AgendaContext, AskDeliveries, Places, PlacesPort } from './contract/index.ts';
import { AsksRulesFile } from './contract/rules.ts';
import {
  ANSWER_RIGHT,
  AskAnsweredV2,
  AskArchivedV2,
  AsksChangedV2,
  AsksDbFile,
  AsksPortV2,
  OwnerWordsReads,
  TopicActivity,
  AgendaModes,
  TopicsModes,
  TopicsLive,
} from './contract/v2/index.ts';
import generated, { ui } from './manifest/generated/actions.ts';

/**
 * Asks (§2.2): every question for the owner and the owner's answers; the Agenda plugin is how you see them. Core,
 * because answering is a security act.
 *
 * Routes: today's descriptors (`lib/runtime/mounts/agenda.ts`, `agenda-clear.ts`) field for field, plus the two the
 * dispatcher requires. `/v1/sessions/:sessionId/agenda…` moved to `/v1/ferrets/:ferretId/agenda…` (§1.4); the
 * machine agenda and `/v1/agenda/open` are the Agenda plugin's.
 */
const AGENDA_AUDIT = {
  skip: 'an agenda change is recorded on the item itself; a config confirm records its own act',
} as const;
const AGENDA_GUARD = {
  none: 'ask words a ferret, the daemon or the owner wrote; an input holds its prompt, never the value typed',
} as const;
const read = { minimum: 'operator', caller: 'any', noStore: true, audit: AGENDA_AUDIT, guard: AGENDA_GUARD } as const;

export default definePlugin({
  id: 'asks',
  title: 'Asks',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  words: [
    { word: 'ask', means: 'something you must decide or do', insteadOf: ['attention', 'request'] },
    { word: 'notice', means: 'something you should know; no answer', insteadOf: ['notification'] },
    { word: 'answer', means: 'your reply to an ask', insteadOf: ['response'] },
  ],
  needs: { gate: GatePort },
  provides: { asksV2: AsksPortV2, places: PlacesPort },
  workers: ['asks-db'],
  ui,
  data: {
    state: [AsksDbFile, AsksRulesFile],
    publishes: [AskAnsweredV2, AskArchivedV2, AsksChangedV2],
  },
  hooks: {
    // `topic.activity`: what still runs on a topic, provided by Board (open tasks; Loops joins with its watches); read when a topic is pruned.
    offers: [
      { hook: AskDeliveries },
      { hook: OwnerWordsReads },
      { hook: AgendaContext },
      { hook: TopicActivity },
      { hook: TopicsLive },
      { hook: AgendaModes },
      // Topics' switch for one ferret: asked at each topic a ferret makes and by every reader of a right (merge, plan, "own").
      { hook: TopicsModes },
      // What plugins add to a task's plan, its ferret's start and its verbs (docs/places.md).
      { hook: Places },
    ],
    takes: [{ hook: SyncObjects }],
  },
  actions: {
    ...generated,
    routes: [
      route('GET /v1/ferrets/:ferretId/agenda/:id', read),
      // BREACH-audited (docs/relay-protocol.md §14): ask words and status only, never a secret, token or pane text. The one digest
      // in it is a held configuration change's (`confirms.etag`, accepted in docs/security/agenda-answer-size.md); no held-config port is wired today,
      // so no item carries one yet.
      route('GET /v1/ferrets/:ferretId/agenda', { ...read, compress: true }),
      // The owner's standing rules a ferret keeps (contract/rules.ts): read, and add / replace / drop as one action, applied once per request id.
      route('GET /v1/ferrets/:ferretId/agenda-rules', read),
      route('POST /v1/ferrets/:ferretId/agenda-rules', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/ferrets/:ferretId/agenda-rules' },
      }),
      // Gated by who acts, and refused to a device that only reads and chats (docs/grants.md). Applied once per request id for every caller (CORE-6b):
      // an answer replayed up to a week later (the phone's outbox retries after days offline) is the same answer with one
      // effect; `409 outcome_unknown` means read the board.
      route('POST /v1/ferrets/:ferretId/agenda', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/ferrets/:ferretId/agenda' },
      }),
      route('GET /v1/ferrets/:ferretId/agenda/:id/document', read),
      // The raiser's or the owner's replace-the-item (`fy agenda put`): applied once per request id; a stale etag is a 409 and nothing changes.
      route('PUT /v1/ferrets/:ferretId/agenda/:id', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/ferrets/:ferretId/agenda/:id/document' },
      }),
      route('GET /v1/ferrets/:ferretId/agenda/:id/conversation', read),
      route('GET /v1/ferrets/:ferretId/agenda/:id/versions', read),
      route('GET /v1/ferrets/:ferretId/agenda/:id/versions/:version', read),
      // The two objects (Work wiring E7a): a topic and an agenda are written WHOLE (PUT with the etag read); no append route exists.
      // The topic object's own five routes (`/v1/topics…`) are the Topics plugin's: it declares and mounts them.
      route('POST /v1/agendas', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/agendas' },
      }),
      route('GET /v1/agendas', read),
      route('GET /v1/agendas/:id', read),
      route('GET /v1/agendas/:id/previous', read),
      route('GET /v1/agendas/:id/talk', read),
      route('PUT /v1/agendas/:id', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/agendas/:id' },
      }),
      // His tick on a step of an item's current round (the owner's only): moves no version and is no answer. Applied once per request id.
      route('PUT /v1/agendas/:id/ticks', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/agendas/:id' },
      }),
      // The owner's (or a lead's) reply to the current round: the asks service's exactly-once answer, after the check that it fits the round.
      route('POST /v1/agendas/:id/answer', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/agendas/:id' },
      }),
      // A ferret joins agenda items of its own into one (the owner any) and takes a join back (docs/agenda.md, "Joining items").
      route('POST /v1/agendas/:id/merge', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/agendas/:id' },
      }),
      route('POST /v1/agendas/:id/unmerge', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/agendas/:id' },
      }),
      // Requests (Work wiring E24): the stack (the owner's), a lead's one-time promotion of a ferret's raise, and the end of a Request whose cause ended.
      route('GET /v1/requests', read),
      // The Requests page's list: the owner's Requests, open and lately ended, each once (the core's own, so it works with the Agenda off).
      route('GET /v1/requests/rows', read),
      route('GET /v1/ferrets/:ferretId/requests', read),
      route('GET /v1/requests/ends', read),
      // What waits on the owner on an agenda object, whole: the core's own views draw it while Agenda is off (the owner's; a ferret reads only the title and the task of what was asked about its own tasks).
      route('GET /v1/questions', read),
      route('POST /v1/agendas/:id/promote', {
        ...read,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/agendas/:id' },
      }),
      // The button of an act that rests while its ferret reads what the person wrote on the item (`contract/v2/hung.ts`).
      route('POST /v1/agendas/:id/show-button', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/agendas/:id' },
      }),
      route('POST /v1/requests/:id/end', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/agendas/:id' },
      }),
      // The Requests page's two acts on a notice-Request: Later (until a future instant, or null) and PUT AWAY (an ended login, a signed-out GitHub account).
      route('POST /v1/requests/:id/later', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/requests/rows' },
      }),
      route('POST /v1/requests/:id/put-away', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/requests/rows' },
      }),
      ...generated.routes,
    ],
  },
  instructions: [
    // Each text speaks of its own thing only; a text about two is given only where both run (docs/launch-settings.md, "Texts stack").
    { id: 'asks', text: 'instructions/chat.md', when: { role: 'lead', withoutPlugin: 'agenda' }, order: 0 },
    // How work goes where nothing keeps tasks: the Board says it in its own words, with its commands.
    { id: 'work', text: 'instructions/work.md', when: { withoutPlugin: 'board' }, order: 1 },
    { id: 'writing', text: 'instructions/writing.md', when: { role: 'lead' } },
    {
      id: 'notify',
      text: 'instructions/notify.md',
      when: { role: 'lead', background: false, withoutPlugin: 'agenda' },
    },
    // A ferret that works in the background with no lead: it reads this in place of every text about asking the owner.
    { id: 'background', text: 'instructions/background.md', when: { role: 'lead', background: true } },
  ],
});
