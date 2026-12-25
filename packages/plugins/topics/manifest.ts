import { AsksPortV2, TopicsLive } from '@ferretry/core-asks/contract/v2';
import { LaunchParts } from '@ferretry/core-ferrets/contract';
import { definePlugin, route } from '@ferretry/kernel/manifest';
import { TOPICS } from './contract/index.ts';

/**
 * Topics: the record of work that goes on for days and of facts needed again, as a plugin of its own. Step 2 of the untangling: this
 * plugin DECLARES and MOUNTS the five routes of the topic object (`/v1/topics…`); the handlers and the stored rows are still Asks'
 * (the rows stay in `asks.sqlite` for good, behind the port). Same URLs, same grants, same answers as before.
 */
const AUDIT = {
  skip: 'a topic change is recorded on the topic itself; the item it holds records its own answers',
} as const;
const GUARD = {
  none: 'ask words a ferret, the daemon or the owner wrote; an input holds its prompt, never the value typed',
} as const;
const read = { minimum: 'operator', caller: 'any', noStore: true, audit: AUDIT, guard: GUARD } as const;

export default definePlugin({
  id: TOPICS,
  title: 'Topics',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],

  needs: { asks: AsksPortV2 },

  // While this plugin runs, Asks reads and applies a topic's stored permission; off, a stored `own` counts as `ask` (the gate).
  hooks: { takes: [{ hook: TopicsLive, key: 'topics' }, { hook: LaunchParts }] },

  instructions: [
    // An item and its topic together: only where both run. How a task and a topic meet is the Board's (`tasks-topics.md`).
    { id: 'agenda-topics', text: 'instructions/agenda-topics.md', when: { role: 'lead', withPlugin: 'agenda' } },
    { id: 'topics', text: 'instructions/topics.md', when: { role: 'lead' } },
    // WHEN unfinished work is written down. With the agenda on, its own texts say so.
    { id: 'topics-chat', text: 'instructions/topics-chat.md', when: { role: 'lead', withoutPlugin: 'agenda' } },
  ],

  actions: {
    routes: [
      route('POST /v1/topics', {
        ...read,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/topics' },
      }),
      route('GET /v1/topics', read),
      route('GET /v1/topics/:id', read),
      // The version a topic's last whole write replaced (E20b): the same read, the same grants.
      route('GET /v1/topics/:id/previous', read),
      route('PUT /v1/topics/:id', {
        ...read,
        idempotent: { via: 'kernel', windowHours: 168, reconcile: 'GET /v1/topics/:id' },
      }),
    ],
  },
});
