import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { BoardPort } from '@ferretry/plugin-board/contract';
import { ConversationPort } from '@ferretry/plugin-conversation/contract';
import { PullsPort } from '@ferretry/plugin-pulls/contract';
import { AgendaPort } from '@ferretry/plugin-agenda/contract';
import { RuntimesPort } from '@ferretry/plugin-runtimes/contract';
import { PlacementPort } from '@ferretry/plugin-terminals/contract';
import { UsagePort } from '@ferretry/plugin-usage/contract';
import { definePlugin } from '@ferretry/kernel/manifest';
import {
  DecisionPort,
  LOOP_CEILING_CONFIG,
  LOOP_PROJECTS_CONFIG,
  LOOPS_CONFIG,
  LOOPS_STATE,
  LoopsPort,
  WATCH_CONFIG,
} from './contract/index.ts';
import actions, { data, hooks, ui } from './manifest/generated/actions.ts';

/**
 * Loops (PLAN §5): repeating work toward one outcome. L1 is the definition side — the loop files, a project's settings and the
 * machine ceiling (all config, default-deny loosening), the `loops.sqlite` rows, and the `fy loop` verbs, which are the ONLY
 * door an agent has to a loop. There is no loop runner here (L2) and no screen (L4). The ROUND runner (E10, `fy round start`)
 * drives a make task's rounds.
 *
 * This file is the hand-written shell: identity, what the plugin needs, provides and uses, and its state. Everything it
 * declares to the outside (routes, verbs, panels, the renderer, the hooks it takes and the event it publishes) is one
 * feature's fragment under `manifest/actions/NN-<feature>.actions.ts` (loops, rounds, watches, panels), merged in
 * file-name order by `manifest/generated/actions.ts`: a feature is a new fragment and this file is not edited. The number
 * prefix is the order, which the package's contract hash covers.
 */
export default definePlugin({
  id: 'loops',
  title: 'Loops',
  version: '5.0.0',
  api: 5,
  core: false,
  // A loop starts many ferrets, so the owner turns it on; until then nothing speaks of it.
  startsOff: true,
  kinds: ['command', 'view'],

  // A loop builds a task and a watch looks at one, so with tasks off there is no loop.
  needs: { ferrets: FerretsPort, board: BoardPort },
  // E10: the round runner reads CI by commit (Pulls), types to ferrets (Conversation) and runs a spec's check
  // commands inside the lead's limits (Placement), and names who MAKES each reviewer runtime (Runtimes), so two reviewers of one maker
  // are refused at the start. Each is optional: a plugin that is off leaves a run waiting, never failing.
  /** Also Conversation: the wake of a watch (E12, caller `loops`); Placement: the lead's limits slice for a probe; Decisions (E13): the Warden's decision API and cheap model, asked only when a watch's rules leave a doubt. */
  uses: {
    asks: AsksPortV2,
    agenda: AgendaPort,
    pulls: PullsPort,
    conversation: ConversationPort,
    placement: PlacementPort,
    runtimes: RuntimesPort,
    decisions: DecisionPort,
    usage: UsagePort,
  },
  provides: { loops: LoopsPort },

  actions,
  hooks,
  ui,

  // A lead reads how to start rounds and watches; Loops' words, so with Loops off a ferret is told nothing of them.
  instructions: [{ id: 'loops', text: 'instructions/loops.md', when: { role: 'lead' } }],

  data: {
    state: [...LOOPS_STATE],
    config: [LOOPS_CONFIG, LOOP_PROJECTS_CONFIG, LOOP_CEILING_CONFIG, WATCH_CONFIG],
    ...data,
  },

  workers: ['loops-db'],

  /**
   * E10: `git rev-parse HEAD` (sealed, read only) and `sh -c` for a spec's APPROVED check commands, started as the lead inside its
   * limits. E12: `sh` runs a command probe's text and `curl` an http probe, ONLY for an owner-approved watch, as the lead, in its
   * limits slice and with the kernel's sealed environment (see daemon/lib/watch/probes.ts). `env`, `systemd-run`, `ionice`,
   * `taskpolicy` and `nice` are what Terminals' Placement wraps a child in (docs/ferret-limits.md).
   */
  permissions: {
    spawn: ['git', 'sh', 'curl', 'env', 'systemd-run', 'ionice', 'taskpolicy', 'nice'],
    network: [],
    secrets: [],
    roots: ['work', 'worktrees'],
  },
});
