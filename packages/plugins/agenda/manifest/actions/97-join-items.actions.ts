/**
 * Joining agenda items into one, and taking a join back (docs/agenda.md, "Joining items"): the owner any, a ferret its own. The addresses and the verb are
 * declared here, on the part that shows items; Asks does the work and hands this plugin the handlers (`AsksApiV2.itemJoinRoutes`).
 */
import { ANSWER_RIGHT } from '@ferretry/core-asks/contract/v2';
import { manifestFragment, route, verb } from '@ferretry/kernel/manifest';

const join = {
  minimum: 'operator',
  caller: 'any',
  noStore: true,
  capability: ANSWER_RIGHT,
  audit: { skip: 'an agenda change is recorded on the item itself; a config confirm records its own act' },
  guard: {
    none: 'ask words a ferret, the daemon or the owner wrote; an input holds its prompt, never the value typed',
  },
  idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/agendas/:id' },
} as const;

export default manifestFragment({
  routes: [
    route('POST /v1/agendas/:id/merge', join),
    route('POST /v1/agendas/:id/unmerge', join),
    route('POST /v1/agendas/:id/reply', join),
  ],
  cli: [
    verb('agenda merge', {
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
    verb('agenda reply', {
      summary:
        'answer what the owner asked back on an item, ON the item: your words stand beside it, the question and its options stay as they are, and it goes back to them',
      args: [
        { name: 'id', help: 'the item, like ^A3' },
        { name: 'text', help: 'your answer, in words', variadic: true },
      ],
      options: [],
    }),
  ],
});
