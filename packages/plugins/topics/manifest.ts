import { ANSWER_RIGHT, AsksPortV2, TopicsLive, TopicsModes } from '@ferretry/core-asks/contract/v2';
import { FerretChanged, FerretsPort, LaunchParts } from '@ferretry/core-ferrets/contract';
import {
  CONVERSATION_MODES_SLOT,
  ConversationPort,
  MODES_FILE_FORMAT,
  ModesFileSchema,
} from '@ferretry/plugin-conversation/contract';
import type { VerbArgDecl, VerbOptionDecl } from '@ferretry/kernel/manifest';
import { defineState } from '@ferretry/kernel/contract';
import { definePlugin, panel, route, screen, verb } from '@ferretry/kernel/manifest';
import { ITEM_TOPIC_PAGE_SLOT, TOPICS, TOPICS_MODE_CHANGED_AUDIT } from './contract/index.ts';

/**
 * Topics: the record of work that goes on for days and of facts needed again, as a plugin of its own. Step 2 of the untangling: this
 * plugin DECLARES and MOUNTS the five routes of the topic object (`/v1/topics…`); the handlers and the stored rows are still Asks'
 * (the rows stay in `asks.sqlite` for good, behind the port). Same URLs, same answers as before; the two that write ask for `ANSWER_RIGHT`. Step 9: the topic's page is
 * this plugin's too, at the address it always had; what another plugin knows of a topic it draws there itself, in a slot.
 */
const AUDIT = {
  skip: 'a topic change is recorded on the topic itself; an item linked to it records its own answers',
} as const;
const GUARD = {
  none: 'ask words a ferret, the daemon or the owner wrote; an input holds its prompt, never the value typed',
} as const;
const ID: VerbArgDecl = { name: 'id', help: 'the topic, like T12 (without the #: a shell drops it)' };
const FILE: VerbOptionDecl = { flag: '-f, --file <path>', help: 'the document, YAML or JSON, or - for stdin' };

const read = { minimum: 'operator', caller: 'any', noStore: true, audit: AUDIT, guard: GUARD } as const;

/** Each ferret's own recorded topics mode (`state/topics/modes.json`); a recorded value always wins over "on". */
const MODES = defineState({
  name: 'modes',
  path: 'modes.json',
  store: 'json',
  format: MODES_FILE_FORMAT,
  schema: ModesFileSchema,
});

export default definePlugin({
  id: TOPICS,
  title: 'Topics',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],

  needs: { asks: AsksPortV2, ferrets: FerretsPort },
  // Conversation (optional): the line a switch leaves for the ferret's next message goes through it.
  uses: { conversation: ConversationPort },

  // While this plugin runs, Asks reads and applies a topic's stored permission; off, a stored `own` counts as `ask` (the gate).
  hooks: {
    takes: [
      { hook: TopicsLive, key: 'topics' },
      { hook: TopicsModes, key: 'topics' },
      { hook: LaunchParts },
      // A removed ferret takes its switch row with it (an archived one keeps it: a ferret that comes back keeps what the owner pressed).
      { hook: FerretChanged },
    ],
  },
  // Topics mode: each ferret's own recorded switch (`state/topics/modes.json`), written only when somebody presses it.
  data: { state: [MODES] },

  instructions: [
    // An item and its topic together: only where both run. How a task and a topic meet is the Board's (`tasks-topics.md`).
    {
      id: 'agenda-topics',
      text: 'instructions/agenda-topics.md',
      when: { role: 'lead', background: false, withPlugin: 'agenda' },
    },
    { id: 'topics', text: 'instructions/topics.md', when: { role: 'lead' } },
    // WHEN unfinished work is written down. With the agenda on, its own texts say so.
    { id: 'topics-chat', text: 'instructions/topics-chat.md', when: { role: 'lead', withoutPlugin: 'agenda' } },
  ],

  actions: {
    routes: [
      // Topics mode: whether a ferret may make topics of its own (the switch Agenda and Work have, beside them in the ferret's Options).
      route('GET /v1/ferrets/:ferretId/topics-mode', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read of one switch' },
        guard: { none: 'a boolean and a sentence' },
      }),
      route('PATCH /v1/ferrets/:ferretId/topics-mode', {
        minimum: 'operator',
        caller: 'any',
        capability: ANSWER_RIGHT,
        noStore: true,
        // It opens and shuts a right (the merge grant), so it is recorded, as Agenda's and Work's are.
        audit: { record: TOPICS_MODE_CHANGED_AUDIT },
        naturallyIdempotent: 'sets one switch; the same press again changes nothing and leaves no second line',
        guard: { none: 'a boolean and a sentence' },
      }),
      route('POST /v1/topics', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/topics' },
      }),
      route('GET /v1/topics', read),
      route('GET /v1/topics/:id', read),
      // The cards of the open topics, one small read with no topic body (the list's own row stays for older apps).
      route('GET /v1/topic-overview', read),
      // The version a topic's last whole write replaced (E20b): the same read, the same grants.
      route('GET /v1/topics/:id/previous', read),
      route('PUT /v1/topics/:id', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/topics/:id' },
      }),
      // The owner's: close a topic (a ferret's new work on it is refused with the reason) and open it again.
      route('POST /v1/topics/:id/close', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/topics/:id' },
      }),
      route('POST /v1/topics/:id/open', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/topics/:id' },
      }),
      // Joining topics into one, and taking a join back: the owner, or the lead that may (the daemon decides).
      route('POST /v1/topics/:id/merge', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/topics/:id' },
      }),
      route('POST /v1/topics/:id/unmerge', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/topics/:id' },
      }),
      // What ferrets tidied up by themselves (a close, a delete, a join), with Undo for 30 days.
      route('GET /v1/tidy', read),
      // A lead ferret's or the owner's: delete a topic (out of every list at once, back for 30 days with open).
      route('POST /v1/topics/:id/delete', {
        ...read,
        capability: ANSWER_RIGHT,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/topics/:id' },
      }),
    ],
    // `fy topic …`: a topic is written WHOLE, from a file, with the etag the last read printed; no verb appends to it.
    cli: [
      verb('topic mode', {
        summary: 'switch topics mode for a ferret: whether it may make topics of its own',
        args: [{ name: 'mode', help: 'on or off', optional: true }],
        options: [{ flag: '--ferret <id>', help: 'the ferret to read or switch' }],
      }),
      verb('topic new', {
        summary:
          'create a topic: premise, context and free-form tabs, from a file (refused when an open topic is near)',
        args: [],
        options: [
          FILE,
          { flag: '--new', help: 'it is another topic than those you have: nothing is compared' },
          { flag: '--reason <why>', help: 'with --new, if you want: why it is another topic' },
        ],
      }),
      verb('topic show <id>', {
        summary: 'print a topic and the open items linked to it (--changes: what its last rewrite changed)',
        args: [ID],
        options: [
          { flag: '--yaml', help: 'print the whole document as the file `put` takes back' },
          {
            flag: '--changes',
            help: 'print what the last rewrite changed (this version against the one it replaced), as text',
          },
        ],
      }),
      verb('topic put <id>', {
        summary:
          'replace the whole topic with the edited file `topic show <id> --yaml` printed (refused if it changed since)',
        args: [ID],
        options: [FILE],
      }),
      verb('topic autonomy <id> <value>', {
        summary: 'owner: set own (including merge grant) or ask for this topic',
        args: [ID, { name: 'value', help: 'own or ask' }],
        options: [],
      }),
      verb('topic pin <id> <text>', {
        summary: 'owner: pin a suggestion on the topic',
        args: [ID, { name: 'text', help: 'one line, at most 200 characters' }],
        options: [],
      }),
      verb('topic close <id>', {
        summary:
          'close a topic (the owner; a lead ferret for its own and those of the ferrets below it, with --why). Open it again with topic open',
        args: [ID],
        options: [{ flag: '--why <text>', help: 'one short line: the owner reads it with an Undo, the lead is told' }],
      }),
      verb('topic merge', {
        summary:
          'join topics into one: their items, answers and words move whole, the old numbers lead to the new one, and the join can be taken back',
        args: [
          {
            name: 'from',
            help: 'the topics to join, like T9 T7 (without the #: a shell drops it)',
            optional: true,
            variadic: true,
          },
        ],
        options: [
          { flag: '--into <topic>', help: 'the topic they are joined into, like T4' },
          {
            flag: '--undo <topic>',
            help: 'take back the join of this topic, like T9, instead of joining (for 30 days, if nothing was written to it since)',
          },
          { flag: '--why <text>', help: 'one short line: why they are joined (a ferret always says why)' },
        ],
      }),
      verb('topic open <id>', {
        summary: 'open a closed or deleted topic again (takes back a close or a delete of a ferret)',
        args: [ID],
        options: [],
      }),
      verb('topic delete <id>', {
        summary:
          'delete a topic: out of every list at once, back with topic open for 30 days; its items, tasks and answers stay (the owner; a lead ferret for its own, with --why)',
        args: [ID],
        options: [{ flag: '--why <text>', help: 'one short line the owner reads with an Undo' }],
      }),
      verb('topic unpin <id> <pin-id>', {
        summary: 'owner: remove a pinned suggestion',
        args: [ID, { name: 'pin-id', help: 'the pinned suggestion id from topic show' }],
        options: [],
      }),
      verb('topic ls', {
        summary: 'list the open topics (inside a ferret: yours first with their open items, then how many are others)',
        args: [],
        options: [],
      }),
      verb('topic items <id>', {
        summary: 'list the items linked to a topic, newest first',
        args: [ID],
        options: [
          { flag: '--state <state>', help: 'only this state, like open or closed' },
          { flag: '--before <id>', help: 'the next page of the closed ones: the id the last page ended with' },
        ],
      }),
    ],
  },

  ui: {
    screens: [
      // The topics of a machine, by address only: topics belong to their ferret (its side panel), so no menu entry lists them all.
      screen('topics', { path: 'topics' }),
      // One topic's page (Work E16): its document, its pages, and the tabs other plugins fill.
      screen('topic', { path: 'topic/:topic' }),
    ],
    panels: [
      // The topics of ONE ferret, beside its chat: a tab of the side panel, and on a phone of the row on top.
      panel('ferret.side', { id: 'topic', order: 9 }),
      panel(CONVERSATION_MODES_SLOT, { id: 'ferret-topics-mode', order: 21 }),
      // A page of a topic inside an item of the Agenda (its `from-topic` tab).
      panel(ITEM_TOPIC_PAGE_SLOT, { id: 'item-topic-page', order: 10 }),
    ],
  },
});
