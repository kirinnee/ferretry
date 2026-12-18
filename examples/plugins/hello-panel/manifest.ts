import { cap } from '@ferretry/core-gate/contract';
import { definePlugin, panel, route } from '@ferretry/kernel/manifest';

/**
 * Hello Panel: a plugin you added. The daemon reads this file as data (it is never run: only literals and the SDK's builders are understood),
 * shows you what it declares, and loads nothing until you approve it. Change `version` and `whatChanged` with every edit:
 * you read `whatChanged` at the yes, above the diff.
 */
export default definePlugin({
  id: 'hello-panel',
  title: 'Hello Panel',
  version: '0.1.0',
  api: 5,
  core: false,
  kinds: ['command'],
  author: 'you',
  describe: 'A side panel that shows what time the daemon thinks it is.',
  whatChanged: 'First version.',

  actions: {
    routes: [
      route('GET /v1/hello-panel/time', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read: it changes nothing' },
        guard: { none: 'a fixed answer: the clock' },
      }),
    ],
  },

  ui: {
    panels: [panel('ferret.side', { id: 'time', order: 90 })],
  },
});
