import { definePlugin } from '@ferretry/kernel/manifest';
import { LoopsPort, RoundsHalfPort } from '@ferretry/plugin-loops/contract';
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

  needs: { half: RoundsHalfPort },
  provides: { loops: LoopsPort },

  actions,
  hooks,
  ui,

  // A lead reads when to start a loop; with loops off a ferret is told nothing of them.
  instructions: [{ id: 'loops', text: 'instructions/loops.md', when: { role: 'lead' } }],
});
