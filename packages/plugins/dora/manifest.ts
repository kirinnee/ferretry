import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { cap } from '@ferretry/core-gate/contract';
import { definePlugin, panel, route, screen } from '@ferretry/kernel/manifest';
import { BoardPort } from '@ferretry/plugin-board/contract';
import { UsagePort } from '@ferretry/plugin-usage/contract';

/**
 * DORA: how long a wish took from the owner's words to the owner's yes, where that time went and what it cost (docs/dora.md). It measures
 * nothing and stores nothing: it adds up what Board, Asks and Usage already hold, when the task's page is. Off, a task's page is as before.
 *
 * Without Usage only the clock is known, and the answer says so. Without Board there is no task and no page to stand on: it rests, and
 * Board is switched off without a word about it.
 */
export default definePlugin({
  id: 'dora',
  title: 'DORA',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],

  needs: { ferrets: FerretsPort, asks: AsksPortV2 },
  uses: { board: BoardPort, usage: UsagePort },

  actions: {
    routes: [
      route('GET /v1/dora/tasks/:taskId', {
        minimum: 'operator',
        // It adds up ferrets of any lineage, so it is a person's read: a ferret reads its own lineage in Time.
        caller: 'person',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read of the times, tokens and cost of one task' },
        guard: { none: 'milliseconds, fixed words, counts, dollars and ferret names; no message, command or path' },
      }),
      route('GET /v1/dora/tasks/:taskId/weeks', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read of the times of the finished tasks of one project' },
        guard: { none: 'milliseconds, counts and the names of public tasks, which a person reads on the board' },
      }),
    ],
  },

  ui: {
    screens: [screen('weeks', { path: 'dora/:task' })],
    panels: [panel('card.detail', { id: 'wish-time', order: 28 })],
  },
});
