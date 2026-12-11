import { definePlugin, route, settingsTab, verb } from '@ferretry/kernel/manifest';
import {
  FEED_HELD,
  FeedChanged,
  FeedPort,
  FEED_ORIGIN,
  GUARD_NONE,
  SKIP_READ,
  SKIP_REFRESH,
  USE_FLEET,
} from './contract/index.ts';

/**
 * Feed (model-feed plan, slice 1): reads one signed feed every hour (and at boot, and on Refresh) and keeps the last
 * good copy. The daemon half holds the verifier and the job; later slices add the poller that publishes the feed, the
 * panel, and the harness pins. Nothing here changes what a person set: the feed only adds rows to be reviewed.
 *
 * The one host this plugin talks to is the compiled origin. A second, `feed-origin`, answers a host ONLY when a test
 * injects its own origin (the product answers none), so a test can stand a loopback origin in beside the real one.
 */
export default definePlugin({
  id: 'feed',
  title: 'Feed',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command'],

  provides: { feed: FeedPort },

  actions: {
    routes: [
      route('GET /v1/feed', {
        minimum: 'operator',
        caller: 'any',
        capability: USE_FLEET,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/feed/refresh', {
        minimum: 'operator',
        caller: 'any',
        capability: USE_FLEET,
        noStore: true,
        audit: SKIP_REFRESH,
        guard: GUARD_NONE,
        naturallyIdempotent: 'a second read of the same signed file finds the same sequence and changes nothing',
      }),
    ],
    cli: [
      verb('feed status', {
        summary: 'say what the model feed holds, how old it is, and what the last read did',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('feed refresh', {
        summary: 'read the model feed again now and say what it found',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
    ],
  },

  ui: {
    // Settings › This machine › Updates & models: the last read, its age, the sentence for a refused read, and Refresh.
    settings: [settingsTab('feed', { icon: 'sparkles', group: 'machine', label: 'Updates & models', order: 61 })],
  },

  data: {
    state: [FEED_HELD],
    publishes: [FeedChanged],
  },

  permissions: {
    network: [new URL(FEED_ORIGIN).host, { resolver: 'feed-origin' }],
  },
});
