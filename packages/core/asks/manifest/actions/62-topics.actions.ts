/**
 * The two objects' verbs (Work wiring E7a): `fy topic new|show|put|ls` and `fy topic agenda new|show|put|ls|answer` (also `fy agenda doc …`, same verbs, their home when Topics is off). A topic and an
 * agenda are written WHOLE, from a file, with the etag the last read printed; there is no verb that appends to either. They speak
 * `/v1/topics…` and `/v1/agendas…`, which are Asks' own routes. (The other `fy agenda` verbs speak the per-ferret routes; `add` and `put` write an item here too.)
 */
import { manifestFragment, verb } from '@ferretry/kernel/manifest';
import type { VerbArgDecl, VerbOptionDecl } from '@ferretry/kernel/manifest';

const ID: VerbArgDecl = { name: 'id', help: 'the agenda, like A12' };
const FILE: VerbOptionDecl = { flag: '-f, --file <path>', help: 'the document, YAML or JSON, or - for stdin' };
const CHANGES: VerbOptionDecl = {
  flag: '--changes',
  help: 'print what the last rewrite changed (this version against the one it replaced), as text',
};
const AS_FILE: VerbOptionDecl = { flag: '--yaml', help: 'print the whole document as the file `put` takes back' };

/**
 * The verbs of an agenda written as a whole document (an item with no page), by the name they are run by: `topic agenda …` and
 * `agenda doc …`, their home under `fy agenda` for when Topics is off and `fy topic` is gone (no `ls`: a list goes by topic). All of
 * them are Agenda’s: with the Agenda off they say so and raise nothing, whatever Topics does. Written once.
 */
const agendaVerbs = (prefix: 'topic agenda' | 'agenda doc') => {
  const home = prefix === 'agenda doc';
  // the home speaks of no topic and of no other name: it is what is left when Topics is off
  const idArg: VerbArgDecl = home ? { name: 'id', help: 'the agenda, like A12' } : ID;
  return [
    verb(`${prefix} new`, {
      withPlugin: 'agenda',
      summary: home
        ? 'create an agenda: one ask or update, with its first round and action'
        : 'create an agenda linked to a topic: one ask or update, with its first round and action',
      args: [],
      options: [
        FILE,
        { flag: '--new', help: 'it is another agenda than those you have: nothing is compared' },
        { flag: '--reason <why>', help: 'with --new, if you want: why it is another agenda' },
      ],
    }),
    verb(`${prefix} show <id>`, {
      withPlugin: 'agenda',
      summary:
        'print an agenda: its thread of rounds, links and current action (--changes: what its last rewrite changed)',
      args: [idArg],
      options: [AS_FILE, CHANGES],
    }),
    verb(`${prefix} put <id>`, {
      withPlugin: 'agenda',
      summary:
        'replace the whole agenda (rewrite the last round, or add one after a reply); refused if it changed since',
      args: [idArg],
      options: [
        FILE,
        {
          flag: '--still-true <fields>',
          help: 'optional: the parts you left as they were on purpose (premise, context, whereWeAre)',
        },
      ],
    }),
    verb(`${prefix} answer <id>`, {
      withPlugin: 'agenda',
      summary: 'reply to the current round (owner): the reply must fit the round’s action',
      args: [idArg],
      options: [
        { flag: '--etag <etag>', help: `the etag \`${prefix} show\` printed: a rewritten round is refused` },
        { flag: '--reply <word>', help: 'got-it: reply to a got-it round (- reads it from standard input)' },
        { flag: '--choice <option>', help: 'the id of the option you choose' },
        { flag: '--text <words>', help: 'a note with a choice (- reads it from standard input)' },
        {
          flag: '--match <text>',
          help: 'the word a risky yes carries, like the branch name of a force-push (the page sends it itself; the computer no longer refuses a yes without it)',
        },
        { flag: '--values <path>', help: 'a form’s values, a file of field: value, or - for stdin' },
        { flag: '--later [instant]', help: 'put it away until then; with no time, 14 days (a later round)' },
      ],
    }),
  ];
};

export default manifestFragment({
  cli: [
    // The topic's own verbs (`fy topic new|show|put|ls|items|autonomy|pin|unpin`) are Topics' (`plugins/topics/manifest.ts`).
    ...agendaVerbs('topic agenda'),
    ...agendaVerbs('agenda doc'),
    // Requests (Work wiring E24b): the owner's stack, and the end of one whose cause ended.
    verb('request ls', { summary: 'list the open Requests, soonest expiry first (owner)', args: [], options: [] }),
    verb('request end <id>', {
      summary: 'end one of the open Requests when its cause has ended (its raiser or the owner); ending twice is safe',
      args: [{ name: 'id', help: 'the Request, like A12' }],
      options: [{ flag: '--reason <reason>', help: 'why it ended: reset | signed-in-elsewhere | resolved | cleared' }],
    }),
  ],
});
