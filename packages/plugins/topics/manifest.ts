import { AsksPortV2, TopicsLive } from '@ferretry/core-asks/contract/v2';
import { definePlugin, panel, route, screen } from '@ferretry/kernel/manifest';
import { ITEM_TOPIC_PAGE_SLOT, TOPICS } from './contract/index.ts';

/**
 * Topics: the record of work that goes on for days and of facts needed again, as a plugin of its own. Step 2 of the untangling: this
 * plugin DECLARES and MOUNTS the five routes of the topic object (`/v1/topics…`); the handlers and the stored rows are still Asks'
 * (the rows stay in `asks.sqlite` for good, behind the port). Same URLs, same grants, same answers as before. Step 9: the topic's page is
 * this plugin's too, at the address it always had; what another plugin knows of a topic it draws there itself, in a slot.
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
  // In the chat set while topics cannot be switched off (data rule 6): simple mode keeps them, so `fy agenda all` works there. STEP 7 TAKES THIS OUT AGAIN.
  chatSet: true,

  needs: { asks: AsksPortV2 },

  // While this plugin runs, Asks reads and applies a topic's stored permission; off, a stored `own` counts as `ask` (the gate).
  hooks: { takes: [{ hook: TopicsLive, key: 'topics' }] },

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

  ui: {
    // One topic's page (Work E16): its document, its pages, and the tabs other plugins fill.
    screens: [screen('topic', { path: 'topic/:topic' })],
    // A page of a topic inside an item of the Agenda (its `from-topic` tab).
    panels: [panel(ITEM_TOPIC_PAGE_SLOT, { id: 'item-topic-page', order: 10 })],
  },
});
