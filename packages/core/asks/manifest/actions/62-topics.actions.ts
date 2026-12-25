/**
 * The two objects' verbs (Work wiring E7a): `fy topic new|show|put|ls` and `fy topic agenda new|show|put|ls|answer` (also `fy agenda doc …`, same verbs, their home when Topics is off). A topic and an
 * agenda are written WHOLE, from a file, with the etag the last read printed; there is no verb that appends to either. They speak
 * `/v1/topics…` and `/v1/agendas…`, which are Asks' own routes. (The v4 `fy agenda add|patch|…` verbs keep their own routes.)
 */
import { manifestFragment, verb } from '@ferretry/kernel/manifest';
import type { VerbArgDecl, VerbOptionDecl } from '@ferretry/kernel/manifest';

const ID: VerbArgDecl = { name: 'id', help: 'the topic or agenda, like A12' };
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
        : 'create an agenda on a topic: one ask or update, with its first round and action',
      args: [],
      options: [
        FILE,
        { flag: '--new', help: 'it is a different agenda from the near open one that refused it (needs --reason)' },
        { flag: '--reason <why>', help: 'with --new: why it is a different agenda' },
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
        { flag: '--still-true <fields>', help: 'premise, context or whereWeAre left as they were (comma list)' },
      ],
    }),
    verb(`${prefix} ls`, {
      withPlugin: 'agenda',
      summary: 'list the agendas on a topic, newest first',
      args: [],
      options: [
        { flag: '--topic <id>', help: 'the topic, like A12' },
        { flag: '--state <state>', help: 'only this state, like open or closed' },
        { flag: '--before <id>', help: 'the next page of the closed ones: the id the last page ended with' },
      ],
    }),
    verb(`${prefix} answer <id>`, {
      withPlugin: 'agenda',
      summary: 'reply to the current round (owner): the reply must fit the round’s action',
      args: [idArg],
      options: [
        { flag: '--etag <etag>', help: `the etag \`${prefix} show\` printed: a rewritten round is refused` },
        { flag: '--reply <word>', help: 'got-it: reply to a got-it round' },
        { flag: '--choice <option>', help: 'the id of the option you choose' },
        { flag: '--text <words>', help: 'a note with a choice' },
        { flag: '--match <text>', help: 'what a risky yes needs typed in full, like the branch name of a force-push' },
        { flag: '--values <path>', help: 'a form’s values, a file of field: value, or - for stdin' },
        { flag: '--later [instant]', help: 'put it away until then; with no time, 14 days (a later round)' },
      ],
    }),
  ].filter(entry => prefix === 'topic agenda' || entry.verb !== `${prefix} ls`);
};

export default manifestFragment({
  cli: [
    verb('topic new', {
      withPlugin: 'topics',
      summary: 'create a topic: premise, context and free-form tabs, from a file (refused when an open topic is near)',
      args: [],
      options: [
        FILE,
        { flag: '--new', help: 'it is a different topic from the near open one that refused it (needs --reason)' },
        { flag: '--reason <why>', help: 'with --new: why it is a different topic' },
      ],
    }),
    verb('topic show <id>', {
      withPlugin: 'topics',
      summary: 'print a topic and the agendas open on it (--changes: what its last rewrite changed)',
      args: [ID],
      options: [AS_FILE, CHANGES],
    }),
    verb('topic put <id>', {
      withPlugin: 'topics',
      summary:
        'replace the whole topic with the edited file `topic show <id> --yaml` printed (refused if it changed since)',
      args: [ID],
      options: [FILE],
    }),
    verb('topic autonomy <id> <value>', {
      withPlugin: 'topics',
      summary: 'owner: set own (including merge grant) or ask for this topic',
      args: [ID, { name: 'value', help: 'own or ask' }],
      options: [],
    }),
    verb('topic pin <id> <text>', {
      withPlugin: 'topics',
      summary: 'owner: pin a suggestion on the topic',
      args: [ID, { name: 'text', help: 'one line, at most 200 characters' }],
      options: [],
    }),
    verb('topic unpin <id> <pin-id>', {
      withPlugin: 'topics',
      summary: 'owner: remove a pinned suggestion',
      args: [ID, { name: 'pin-id', help: 'the pinned suggestion id from topic show' }],
      options: [],
    }),
    verb('topic ls', {
      withPlugin: 'topics',
      summary: 'list the open topics (inside a ferret: yours first with their open items, then how many are others)',
      args: [],
      options: [],
    }),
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
