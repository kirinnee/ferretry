import { Places } from '@ferretry/core-asks/contract';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { definePlugin, panel, route, verb } from '@ferretry/kernel/manifest';
import { BoardPort } from '@ferretry/plugin-board/contract';
import { UlSpaces } from '@ferretry/plugin-ul/contract';
import { MARKS } from './contract/state.ts';

const GUARD = {
  none: 'the names, sentences and folders of a project’s own contexts file, which is refused when it looks as if it holds a secret',
} as const;

/**
 * ddd (domain-driven design): a project's contexts, its parts with a meaning and a border of their own. A ferret names the one a task stands
 * in; the tag, the page, the plan, the ferret's start and its reviewer's brief then say it, through the general places (`places`), so Board,
 * Agenda and Topics know nothing of it. STARTS OFF: until the owner turns it on nothing is read and nobody is told a word (docs/ddd.md).
 */
export default definePlugin({
  id: 'ddd',
  title: 'DDD',
  version: '5.0.0',
  api: 5,
  core: false,
  startsOff: true,
  kinds: ['command', 'view'],

  // Who raised an item and what it is about; who leads whom.
  needs: { asks: AsksPortV2, ferrets: FerretsPort },
  // Who holds a task; with Board off there is none.
  uses: { board: BoardPort },

  actions: {
    routes: [
      route('GET /v1/ddd/contexts', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read' },
        guard: GUARD,
      }),
      route('GET /v1/ddd/marks/:id', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read' },
        guard: GUARD,
      }),
      route('PUT /v1/ddd/marks/:id', {
        minimum: 'operator',
        caller: 'any',
        naturallyIdempotent: 'a thing is set to the contexts named, or to none: a repeat writes the same',
        noStore: true,
        audit: { skip: 'a word on a task, an item or a topic, which the plan shows to the owner' },
        guard: GUARD,
      }),
    ],
    cli: [
      verb('ddd [thing]', {
        summary:
          'the contexts of the project you work in (none yet: the form of the file that names them), or with a task, an item or a topic: the one it stands in',
        args: [{ name: 'thing', help: 'a task (F12), an item or a topic (A7)', optional: true }],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('ddd check', {
        summary: 'which imports step into another context that nobody agreed to: it tells, and stops nothing',
        args: [
          { name: 'files...', help: 'the files to look at, or - to read their names from a pipe', optional: true },
        ],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('ddd set', {
        summary: 'say which context a task, an item or a topic stands in, before its plan',
        args: [
          { name: 'thing', help: 'a task (F12), an item or a topic (A7)' },
          { name: 'contexts...', help: 'one context, or two' },
        ],
        options: [
          {
            flag: '--cross <context=why...>',
            help: 'a step into another context, and why: a new decision in the plan',
          },
        ],
      }),
      verb('ddd remove', {
        summary: 'take the context off a task, an item or a topic',
        args: [{ name: 'thing', help: 'a task (F12), an item or a topic (A7)' }],
      }),
    ],
  },

  // How the parts of a project are set up, when the owner asks for it; what one task stands in reaches its ferret through the places.
  // A review started by hand has no task that names a context, so what a crossing weighs is told to every ferret, not only to a loop's reviewer.
  instructions: [
    { id: 'ddd', text: 'instructions/ddd.md', when: { role: 'lead' } },
    { id: 'ddd-borders', text: 'instructions/borders.md' },
  ],

  // The section that says which context a thing stands in: on a task's page (Board's `card.detail`), a topic's and an item's, each in a slot its page
  // offers to every plugin. With this plugin off no panel is placed, and no page asks for anything (app/views/mark-panel.tsx).
  ui: {
    panels: [
      panel('card.detail', { id: 'mark-task', order: 40 }),
      panel('topics.notes', { id: 'mark-topic', order: 10 }),
      panel('agenda.item-notes', { id: 'mark-item', order: 10 }),
    ],
  },

  data: { state: [MARKS] },
  hooks: { takes: [{ hook: Places }, { hook: UlSpaces }] },
  permissions: { roots: ['work'] },
});
