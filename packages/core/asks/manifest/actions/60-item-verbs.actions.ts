/**
 * The item verbs: `fy agenda add|put|show|ls|history|snooze|unsnooze|done|dismiss|merge`, and Asks'. Each speaks the per-ferret item
 * routes (`/v1/ferrets/:ferretId/agenda…`), which are Asks' own: answering is a security act (§2.2). Asks is core, so a ferret can
 * raise, follow and answer its owner with the Agenda plugin off; the Agenda plugin adds only its own views (`fy agenda`, `open`,
 * `mode`, `clear`). The v4 verbs `edit rest log split step needs-info discuss surface send-now` are gone; `answer` and
 * `patch` are still known, only to say what to run instead.
 */
import { manifestFragment, verb } from '@ferretry/kernel/manifest';
import type { VerbArgDecl, VerbOptionDecl } from '@ferretry/kernel/manifest';

/** The agenda item an item verb acts on. */
const ITEM_ID: VerbArgDecl = { name: 'id', help: 'the agenda item, like A3' };

/** What every item verb takes: which board to act on (default: the ferret this runs inside), and --json. */
const SESSION: readonly VerbOptionDecl[] = [
  {
    flag: '-s, --session <id>',
    help: 'the ferret whose board to act on (--ferret says the same; defaults to the ferret this runs inside)',
  },
  { flag: '--json', help: 'print the board as JSON instead of the human rendering' },
];

const DONE_OPTIONS: readonly VerbOptionDecl[] = [
  { flag: '-n, --note <text>', help: 'a note recorded with the resolution (- reads it from standard input)' },
  {
    flag: '--reason <text>',
    help: 'why you close a question the owner has not answered (the owner sees it as withdrawn) (- reads it from standard input)',
  },
  {
    flag: '--result <text>',
    help: 'when the work is done: what came out. The item becomes this result and a Got it; the old words stay in its log (- reads it from standard input)',
  },
  {
    flag: '--ack | --no-ack',
    help: 'with --result: --ack when it could not be done (the owner has to press Got it), --no-ack for what they decided (nothing to press)',
  },
  { flag: '--approve | --reject', help: 'answer a permission ask' },
  { flag: '--choice <label>', help: 'answer a multiple-choice ask with one option label' },
  { flag: '--yes | --no', help: 'answer a yes-or-no item' },
  { flag: '--good | --clarify <text>', help: 'answer an answer-review ask (- reads it from standard input)' },
  { flag: '--answer <text>', help: 'answer an open question (- reads it from standard input)' },
  {
    flag: '--other <text>',
    help: 'answer with your own words instead of the options (- reads it from standard input)',
  },
];

const ADD_OPTIONS: readonly VerbOptionDecl[] = [
  {
    flag: '-f, --file <path>',
    help: 'REQUIRED: the whole item as one file (type: todo, choice, form, long-form or got-it; topic: T12 or newTopic: "<title>"; links: {tasks: [F12]} for the board task it is about), or - for stdin. overview: up to 3 boxes of {label, text}, or left out; now: about 80 words, its last paragraph says what they do; tabs: or the word not-needed',
  },
  { flag: '--new', help: 'this is a different question from the near open item that refused it (needs --reason)' },
  { flag: '--reason <why>', help: 'with --new: why it is a different question; shown on the item' },
  { flag: '--json', help: 'print what was made as JSON' },
];

export default manifestFragment({
  cli: [
    verb('agenda add', {
      withPlugin: 'agenda',
      summary: 'open an item for what the owner must decide, do or read: only when no open one fits',
      args: [],
      options: ADD_OPTIONS,
    }),
    verb('agenda answer <id> <text...>', {
      withPlugin: 'agenda',
      summary: 'gone: answer the owner by rewriting the item (answer: in the file, `agenda put`)',
      args: [ITEM_ID, { name: 'text', help: 'your answer to the owner, in words', variadic: true }],
      options: SESSION,
    }),
    verb('agenda show <id>', {
      withPlugin: 'agenda',
      summary: 'print one item in full: read-only',
      args: [ITEM_ID],
      options: [
        ...SESSION,
        { flag: '--tab <name>', help: 'print only this tab, exactly as written: main, body, or a tab of your own' },
        {
          flag: '--yaml',
          help: 'print the whole item as one YAML file to edit, then write it back with `agenda put`',
        },
      ],
    }),
    verb('agenda patch <id>', {
      withPlugin: 'agenda',
      summary: 'gone: it is now `agenda put`',
      args: [ITEM_ID],
      options: [...SESSION, { flag: '-f, --file <path>', help: 'unused' }],
    }),
    verb('agenda put <id>', {
      withPlugin: 'agenda',
      summary:
        'write the whole open item back: the edited file `agenda show <id> --yaml` printed (words, options, tabs)',
      args: [ITEM_ID],
      options: [
        ...SESSION,
        {
          flag: '-f, --file <path>',
          help: 'the edited item file, or - for stdin; refused if the item changed since you read it',
        },
        {
          flag: '--still-true <fields>',
          help: 'fields left word for word as they were that still hold, like overview,now (never all)',
        },
      ],
    }),
    verb('agenda ls', {
      withPlugin: 'agenda',
      summary: 'list open items, oldest first',
      args: [],
      options: SESSION,
    }),
    verb('agenda guide', {
      withPlugin: 'agenda',
      summary:
        'how to write an item and a page for the owner, with a good and a bad example: read it before you write one',
      args: [],
      options: [],
    }),
    verb('agenda all', {
      withPlugin: 'agenda',
      summary:
        'one page: your own open topics and the items on them (asked, and answered while you were busy), then your old-kind items',
      args: [],
      options: [],
    }),
    verb('agenda history', {
      withPlugin: 'agenda',
      summary: 'show the resolution audit, newest first',
      args: [],
      options: SESSION,
    }),
    verb('agenda snooze <id>', {
      withPlugin: 'agenda',
      summary: 'put an item away until later (owner): it leaves the list and comes back as new',
      args: [ITEM_ID],
      options: [
        ...SESSION,
        { flag: '--for <time>', help: 'how long: like 4h, 90m or 1d' },
        { flag: '--until <time>', help: 'until when: ISO, "in 3h" or a clock time like 17:00' },
      ],
    }),
    verb('agenda unsnooze <id>', {
      withPlugin: 'agenda',
      summary: 'bring a snoozed or replied-to item back to the list now (owner)',
      args: [ITEM_ID],
      options: SESSION,
    }),
    verb('agenda done <id>', {
      withPlugin: 'agenda',
      summary: 'resolve an item, optionally answering its ask',
      args: [ITEM_ID],
      options: [...SESSION, ...DONE_OPTIONS],
    }),
    verb('agenda merge', {
      withPlugin: 'agenda',
      summary:
        'join agenda items into one: the words, replies and links stand in the other, the old number leads there, and it can be taken back',
      args: [{ name: 'from', help: 'the items to join, like A7 A9', optional: true, variadic: true }],
      options: [
        { flag: '--into <item>', help: 'the item they are joined into, like A3' },
        { flag: '--why <text>', help: 'one short line: why they are joined (a ferret always says why)' },
        {
          flag: '--same',
          help: 'they ask the owner the same thing: your own open question closes as withdrawn, and its words stand in the other (without it, it stays open)',
        },
        { flag: '--undo <item>', help: 'take back the join of this item, like A7, instead of joining (for 30 days)' },
      ],
    }),
    verb('agenda dismiss <id>', {
      withPlugin: 'agenda',
      summary: 'dismiss an item without answering it: recorded with who dismissed it',
      args: [ITEM_ID],
      options: [
        ...SESSION,
        { flag: '-n, --note <text>', help: 'a note recorded with the dismissal (- reads it from standard input)' },
      ],
    }),
  ],
});
