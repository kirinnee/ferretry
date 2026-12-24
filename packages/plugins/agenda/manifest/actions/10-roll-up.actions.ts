/** The agenda roll-up: the owner's list screen and its ask page, the side panel, the settings tab, and `fy agenda` / `fy agenda open`. */
import { manifestFragment, panel, route, screen, settable, settingsTab, verb } from '@ferretry/kernel/manifest';
import type { VerbOptionDecl } from '@ferretry/kernel/manifest';
import { AGENDA_CLEARED_AUDIT } from '../../contract/index.ts';

/**
 * The board an item verb acts on, declared on the PARENT too: the shell reads the word after a valued option as that
 * option's value and never as a sub-verb, so `agenda --session done dismiss A1` is `dismiss A1` on the board named "done"
 * (a callsign may equal a verb), and `agenda --session f1 ls` is `ls` on f1.
 */
const TARGET: readonly VerbOptionDecl[] = [
  {
    flag: '-s, --session <id>',
    help: 'target another session; an agent may mutate only its own session; a lead may also edit, surface, done or dismiss in a sub-ferret it started (defaults to the current session)',
  },
  { flag: '--ferret <id>', help: 'the same as --session (`agenda mode` reads it as the ferret to switch)' },
];

const PAGING: readonly VerbOptionDecl[] = [
  { flag: '--limit <n>', help: 'how many asks a page holds' },
  { flag: '--after <cursor>', help: 'continue after the cursor a page named' },
];

export default manifestFragment({
  routes: [
    // AT-REST REASON FOR `keep: true` (and for no longer `noStore`; docs/security/held-inbox-roll-up.md). `noStore`
    // said "may carry credentials, working-tree bytes, or a live feed whose value is freshness". None holds here:
    //  - what is served is authored ask text only (`guard`: no pane, page or vault text); an `input` task's words are already
    //    swapped for the list's fixed sentences, so a secret's name, length and origin are never in a row;
    //  - the app reads it as `view=summary`, whose rows leave off the long prose (premise, decided, still open, impact,
    //    context, the main tab, the ferret's tabs, the folded detail), so what lands on disk is the title, the reason,
    //    the ask and its options, the questions, the form fields, steps, links, the history entries, your replies, the
    //    answer receipts, who raised it and when, and the revisions' names, bounded by the store's
    //    512 KiB per entry (a larger page is simply not held) and 4 MiB per machine;
    //  - freshness is kept honest by the etag: a held page is drawn at once, marked "As of" when old, and replaced or
    //    confirmed (`304`) by the next read, so a stale page is never what is acted on (an answer names its ask's version).
    // An ask's words can still quote anything the ferret saw: the same accepted risk the Inbox's offline copy carried.
    route('GET /v1/agenda/open', {
      minimum: 'operator',
      caller: 'person',
      keep: true,
      compress: true,
      audit: { skip: 'a read of the roll-up' },
      guard: { none: 'asks are authored text; no pane, page or vault text' },
    }),
    // THE ASK READS (G1): what the Agenda screens read, a v2 Find page, one ask, and a child page of it. The same at-rest reason as the
    // roll-up above: authored ask text only (an `input` ask is covered by its fixed sentences), held on the device and asked for again with its etag.
    route('GET /v1/agenda/asks', {
      minimum: 'operator',
      caller: 'person',
      keep: true,
      audit: { skip: 'a read of the ask list' },
      guard: { none: 'asks are authored text; no pane, page or vault text' },
    }),
    route('GET /v1/agenda/asks/:ask', {
      minimum: 'operator',
      caller: 'person',
      noStore: true,
      audit: { skip: 'a read of one ask' },
      guard: { none: 'asks are authored text; no pane, page or vault text' },
    }),
    route('GET /v1/agenda/asks/:ask/:child', {
      minimum: 'operator',
      caller: 'person',
      noStore: true,
      audit: { skip: 'a read of one ask\u2019s tabs, messages or versions' },
      guard: { none: 'asks are authored text; no pane, page or vault text' },
    }),
    // `fy agenda clear` and its page button live in 50-clear-agents; the route stays here because a route's place in the
    // list is part of the package's contract hash, and it sits between the roll-up read and the mode routes.
    route('POST /v1/agenda/clear-agents', {
      minimum: 'operator',
      caller: 'person',
      noStore: true,
      audit: { record: AGENDA_CLEARED_AUDIT },
      guard: { none: 'answers two counts' },
    }),
  ],
  cli: [
    verb('agenda', {
      summary: 'what is waiting on you, grouped',
      args: [{ name: 'verb', help: 'what to do: one of the commands below', optional: true, variadic: true }],
      options: [
        ...TARGET,
        { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ...PAGING,
      ],
    }),
    verb('agenda open', {
      summary: 'every ferret’s open and parked asks, paged',
      args: [],
      options: [
        { flag: '--limit <n>', help: 'how many to show' },
        { flag: '--after <cursor>', help: 'continue after the cursor a page named' },
        { flag: '--json', help: 'print the answer as JSON' },
      ],
    }),
  ],
  ui: {
    screens: [
      screen('agenda', { path: 'agenda', nav: { label: 'Agenda', icon: 'clipboard-list', order: 10 } }),
      screen('agenda-ask', { path: 'agenda/:ferret/:ask' }),
      // One topic's page (Work E16): its document, tasks, decisions, watches and log.
      screen('agenda-topic', { path: 'topic/:topic' }),
    ],
    panels: [panel('ferret.side', { id: 'ferret-agenda', order: 10 })],
    // What a person can change by asking a ferret (`fy setting`): keys of `agenda.yaml`, for every ferret that has no choice of its own.
    settables: [
      settable('agenda.mode', {
        where: 'computer',
        title: 'Agenda mode for new ferrets',
        says: ['agenda', 'questions', 'asks', 'inbox', 'list'],
        value: { kind: 'switch' },
        note: 'A ferret whose own switch was pressed keeps its choice.',
        stored: { file: 'agenda.yaml', key: ['agendaMode'], unset: 'on' },
      }),
      settable('agenda.reminder', {
        where: 'computer',
        title: 'Remind a ferret to use the agenda',
        says: ['agenda', 'remind', 'reminder', 'nudge', 'forgets'],
        value: { kind: 'switch' },
        stored: { file: 'agenda.yaml', key: ['agendaNudge'], unset: 'on' },
      }),
      settable('agenda.deadline-hours', {
        where: 'computer',
        title: 'Deadline warning',
        says: ['agenda', 'deadline', 'due', 'warn', 'warning', 'buzz', 'hours', 'earlier', 'later'],
        value: { kind: 'number', min: 1, max: 168, step: 1, less: 'later', more: 'earlier', unit: ' h before' },
        stored: { file: 'agenda.yaml', key: ['deadlineWarnHours'], unset: '3' },
      }),
    ],
    settings: [
      settingsTab('agenda', {
        icon: 'clipboard-list',
        group: 'agent-settings',
        label: 'Agenda',
        order: 20,
        scope: 'device',
      }),
    ],
    // The ask page OFFERS the `agenda.conversation` slot (contract/slots.ts, lead decision Q9): Conversation contributes
    // the ferret's conversation and composer under an open ask; Agenda imports nothing of Conversation's.
  },
});
