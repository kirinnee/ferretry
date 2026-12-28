import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { definePlugin } from '@ferretry/kernel/manifest';
import { AgendaPort } from '@ferretry/plugin-agenda/contract';
import { BoardPort } from '@ferretry/plugin-board/contract';
import { LoopsPort, RoundsHalfPort } from '@ferretry/plugin-loops/contract';
import { PullsPort } from '@ferretry/plugin-pulls/contract';
import { ROUNDS } from './contract/index.ts';
import actions, { hooks, ui } from './manifest/generated/actions.ts';

/**
 * LOOPS, AS THE OWNER SWITCHES THEM (on screen "Loops"): the rounds that build and review a task, and the loop files. A loop starts
 * many ferrets, so this plugin starts off and only its own line (`rounds: on`) turns it on.
 *
 * It is the switch and the door, and it holds no data: the rows (`loops.sqlite`), the loop files and the runner are the `loops`
 * plugin's ("Watches"), whose watches work alone. Its daemon half asks that plugin for the loops half and mounts it; while this plugin
 * is off that half is never built: no route, no verb, no job, no hook and no word to a ferret.
 */
export default definePlugin({
  id: ROUNDS,
  title: 'Loops',
  version: '5.0.0',
  api: 5,
  core: false,
  startsOff: true,
  kinds: ['command', 'view'],

  needs: { half: RoundsHalfPort, ferrets: FerretsPort },
  // Its panels on a task's page read the task (Board), its checks (Pulls), what the owner was asked about it (Asks, by the Agenda's routes)
  // and which ferret held it (Ferrets).
  uses: { board: BoardPort, asks: AsksPortV2, agenda: AgendaPort, pulls: PullsPort },
  provides: { loops: LoopsPort },

  actions,
  hooks,
  ui,

  // A lead reads when to start a loop; with loops off a ferret is told nothing of them.
  instructions: [{ id: 'loops', text: 'instructions/loops.md', when: { role: 'lead' } }],
});
