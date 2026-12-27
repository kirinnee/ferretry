/**
 * The item verbs: `fy agenda add|answer|show|patch|ls|history|snooze|unsnooze|done|dismiss`, and Asks'. Each speaks the per-ferret item
 * routes (`/v1/ferrets/:ferretId/agenda…`), which are Asks' own: answering is a security act (§2.2). Asks is core, so a ferret can
 * raise, follow and answer its owner with the Agenda plugin off; the Agenda plugin adds only its own views (`fy agenda`, `open`,
 * `mode`, `clear`). The v4 verbs `edit rest log merge split step needs-info discuss surface send-now` are gone in 5.0
 * (`cli/index.ts` answers an old spelling "removed in 5.0").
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
  { flag: '-n, --note <text>', help: 'a note recorded with the resolution' },
  {
    flag: '--reason <text>',
    help: 'why you close a question the owner has not answered (the owner sees it as withdrawn)',
  },
  {
    flag: '--result <text>',
    help: 'when the work is done: what came out. The item becomes this result and a Got it; the old words stay in its log',
  },
  {
    flag: '--ack | --no-ack',
    help: 'with --result: --ack when it could not be done (the owner has to press Got it), --no-ack for what they decided (nothing to press)',
  },
  { flag: '--approve | --reject', help: 'answer a permission ask' },
  { flag: '--choice <label>', help: 'answer a multiple-choice ask with one option label' },
  { flag: '--yes | --no', help: 'answer a yes-or-no item' },
  { flag: '--good | --clarify <text>', help: 'answer an answer-review ask' },
  { flag: '--answer <text>', help: 'answer an open question' },
  { flag: '--other <text>', help: 'answer with your own words instead of the options' },
];

const ADD_OPTIONS: readonly VerbOptionDecl[] = [
  { flag: '-t, --title <text>', help: 'REQUIRED: what this is about, plain words, aim for 40 characters, no IDs' },
  { flag: '--ask <line>', help: 'the ask, when it is not given as words' },
  { flag: '-k, --kind <kind>', help: 'what the human does: reply, choice, permission, review, todo, form …' },
  { flag: '--todo', help: 'a to-do: the human does something; nothing to choose' },
  { flag: '--premise <point>', help: 'REQUIRED: the situation, what is going on (repeat for more points)' },
  { flag: '-c, --context <point>', help: 'REQUIRED: the facts around the situation that bear on the ask (repeat)' },
  { flag: '--decided <point>', help: 'an earlier answer that bears on this (repeat)' },
  { flag: '--still-open <point>', help: 'what is still open to decide (repeat)' },
  { flag: '-o, --option <label>', help: 'a choice label, or "Label: why"; repeat for each option' },
  {
    flag: '--field <spec>',
    help: 'one field of a form (--kind form): "id|one/many/yesno/text|Question|option…"; repeat',
  },
  { flag: '-q, --question <text>', help: 'one thing the human must answer; repeat' },
  { flag: '-w, --why <reason>', help: 'why this needs the human now (defaults to the ask)' },
  { flag: '-r, --resolve <how>', help: 'the concrete action that clears it' },
  { flag: '--term <TERM=meaning>', help: 'spell out one piece of jargon; repeat' },
  { flag: '--recommend <decision>', help: 'your suggested decision; --recommend-why gives the reason' },
  { flag: '--impact <point>', help: 'what happens if nobody answers (repeat); --urgency says by when' },
  {
    flag: '-l, --link <label=target=meaning>',
    help: 'a link that fits in no sentence; best write it into why, the context or where we are: [what it is](address); repeat',
  },
  { flag: '--step <markdown>', help: 'one step the human follows, in order; repeat' },
  { flag: '--body-file <path>', help: '"The full picture", a Markdown file or - for stdin' },
  { flag: '--where-file <path>', help: 'the main tab, "Where we are now", a Markdown file or - for stdin' },
  { flag: '--tab-file <name=file>', help: 'a tab of your own, its words from a Markdown file; repeat' },
  { flag: '--blocking', help: 'you are stopped until the owner answers; --will-block names what it blocks' },
  { flag: '--by <time>', help: 'when it is needed: ISO, "in 3h" or a clock time like 17:00' },
  { flag: '--task <task>', help: 'the board task this item belongs to (F18 or &F18)', withPlugin: 'board' },
  { flag: '--offer-close', help: 'not shown yet: leave it out', hidden: true, withPlugin: 'board' },
  { flag: '--new', help: 'this is a different question from the near open item that refused it (needs --reason)' },
  { flag: '--reason <why>', help: 'with --new: why it is a different question; shown on the item' },
  { flag: '--stage <stage>', help: 'what it needs from the owner now: explainer, question, plan, tracker or test' },
  { flag: '--json-file <path>', help: 'read these fields as JSON from a file, or - for stdin' },
  {
    flag: '-f, --file <path>',
    help: 'the whole item as one file (type: todo, choice, form, long-form or got-it; topic: T12 or newTopic: "<title>"), or - for stdin. Say every part every time (about, where, need, tabs): 1 to 3 sentences, or the word not-needed. The first sentence of need is always in view: keep it under 45 characters',
  },
];

export default manifestFragment({
  cli: [
    verb('agenda add [ask...]', {
      withPlugin: 'agenda',
      summary: 'open an agenda for what the owner must decide or do: only when no open one fits',
      args: [{ name: 'ask', help: 'the ask, in words (or give it with --ask)', optional: true, variadic: true }],
      options: [...SESSION, ...ADD_OPTIONS],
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
          help: 'fields left word for word as they were that still hold, like premise,context (never all)',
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
        'how to write a context and a page for the owner, with a good and a bad example: read it before you write one',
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
    verb('agenda dismiss <id>', {
      withPlugin: 'agenda',
      summary: 'dismiss an item without answering it: recorded with who dismissed it',
      args: [ITEM_ID],
      options: [...SESSION, { flag: '-n, --note <text>', help: 'a note recorded with the dismissal' }],
    }),
  ],
});
