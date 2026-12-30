import { PlacesPort } from '@ferretry/core-asks/contract';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { BoardPort } from '@ferretry/plugin-board/contract';
import { ConversationPort } from '@ferretry/plugin-conversation/contract';
import { PullsPort } from '@ferretry/plugin-pulls/contract';
import { AgendaPort } from '@ferretry/plugin-agenda/contract';
import { RuntimesPort } from '@ferretry/plugin-runtimes/contract';
import { PlacementPort } from '@ferretry/plugin-terminals/contract';
import { definePlugin } from '@ferretry/kernel/manifest';
import {
  DecisionPort,
  LOOP_CEILING_CONFIG,
  LOOP_PROJECTS_CONFIG,
  LOOPS_CONFIG,
  LOOPS_STORE,
  RoundsHalfPort,
  WATCH_CONFIG,
} from './contract/index.ts';
import actions, { data, hooks, ui } from './manifest/generated/actions.ts';

/**
 * Two things over one file of rows (`loops.sqlite`), which this plugin owns:
 *  - WATCHES ("Watches" on screen): a probe on a timer that wakes a lead when something happened. On by itself: a watch starts no
 *    ferret and spends nothing. One its ferret may run by itself begins at once; any other waits for the owner's yes.
 *  - LOOPS (PLAN §5): the loop files, a project's settings and the machine ceiling (all config, default-deny loosening), and the ROUND
 *    runner (E10) that drives a make task's rounds. A loop starts many ferrets, so this half runs only when the plugin `rounds`
 *    ("Loops" on screen, off until the owner's own line) asks for it through `RoundsHalfPort`; its routes, verbs, panels and words are there.
 *
 * This file is the hand-written shell: identity, what the plugin needs, provides and uses, and its state. Everything it
 * declares to the outside (routes, verbs, panels, the renderer, the hooks it takes and the event it publishes) is one
 * feature's fragment under `manifest/actions/NN-<feature>.actions.ts` (watches, panels), merged in
 * file-name order by `manifest/generated/actions.ts`: a feature is a new fragment and this file is not edited. The number
 * prefix is the order, which the package's contract hash covers.
 */
export default definePlugin({
  id: 'loops',
  title: 'Watches',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command', 'view'],

  needs: { ferrets: FerretsPort },
  // E10: the round runner reads the task (Board), CI by commit (Pulls), types to ferrets (Conversation) and runs a spec's check
  // commands inside the lead's limits (Placement), and names who MAKES each reviewer runtime (Runtimes), so two reviewers of one maker
  // are refused at the start. Each is optional: a plugin that is off leaves a run waiting, never failing.
  /** Also Conversation: the wake of a watch (E12, caller `loops`); Placement: the lead's limits slice for a probe; Decisions (E13): the Warden's decision API and cheap model, asked only when a watch's rules leave a doubt. */
  uses: {
    board: BoardPort,
    asks: AsksPortV2,
    agenda: AgendaPort,
    pulls: PullsPort,
    conversation: ConversationPort,
    placement: PlacementPort,
    runtimes: RuntimesPort,
    decisions: DecisionPort,
    /** What other plugins tell a reviewer of a task (docs/places.md). */
    places: PlacesPort,
  },
  /** The loops half, built only when the `rounds` plugin asks for it. */
  provides: { half: RoundsHalfPort },

  actions,
  hooks,
  ui,

  // A lead reads how to start a watch, where there are tasks to watch for. How to start a loop is the `rounds` plugin's text: with loops off no ferret is told of them.
  instructions: [{ id: 'watches', text: 'instructions/watches.md', when: { role: 'lead', withPlugin: 'board' } }],

  data: {
    state: [LOOPS_STORE],
    config: [LOOPS_CONFIG, LOOP_PROJECTS_CONFIG, LOOP_CEILING_CONFIG, WATCH_CONFIG],
    ...data,
  },

  workers: ['loops-db'],

  /**
   * E10: `git rev-parse HEAD` (sealed, read only) and `sh -c` for a spec's APPROVED check commands, started as the lead inside its
   * limits. E12: `sh` runs a command probe's text and `curl` an http probe, ONLY for an approved watch (the owner's yes, or the lead's own right to run anything unasked), as the lead, in its
   * limits slice and with the kernel's sealed environment (see daemon/lib/watch/probes.ts). `env`, `systemd-run`, `ionice`, `choom`,
   * `taskpolicy` and `nice` are what Terminals' Placement wraps a child in (docs/ferret-limits.md).
   */
  permissions: {
    spawn: ['git', 'sh', 'curl', 'env', 'systemd-run', 'ionice', 'choom', 'taskpolicy', 'nice'],
    network: [],
    // A page a ferret watches with no yes and without the right to run anything unasked: https and public addresses alone, no credential (docs/public-web.md).
    publicWeb: true,
    secrets: [],
    roots: ['work'],
  },
});
