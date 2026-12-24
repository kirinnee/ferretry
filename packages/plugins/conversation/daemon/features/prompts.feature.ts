import { PromptAsks, type PromptRoster } from '../prompts/adapters/prompt-asks.ts';
import { StatePromptRecords } from '../prompts/adapters/state-prompt-records.ts';
import { type PromptRead, questionStands } from '../prompts/lib/prompt-wait.ts';
import { QUESTION_ANSWERED_STATE, QUESTION_STATE } from '../../contract/index.ts';
import { parseSessionId } from '../seams/ferret-id.ts';
import type { ConversationFeature } from './types.ts';

/**
 * The Agenda's card for a ferret parked on a permission prompt or a dialog (a task raised under `prompt:<entry>`). The questions
 * feature's 2 s watch calls `f.late.prompts.sweep` once per tick, between the Agenda's reconcile and the
 * question look, so the one cadence keeps its order.
 */
export default {
  id: 'prompts',
  register: f => {
    const { kernel, ferrets, asks } = f;
    const promptAsks = new PromptAsks(
      asks,
      async ferret => (await ferrets.prompt?.(parseSessionId(ferret))) as PromptRead | undefined,
      new StatePromptRecords(kernel.state),
      message => kernel.log.warn(message),
      () => Date.parse(kernel.clock.now()),
      async ferret => {
        const stored = await kernel.state.read(QUESTION_STATE, ferret);
        return questionStands(stored, await kernel.state.read(QUESTION_ANSWERED_STATE, ferret));
      },
    );
    /** Said once until the ferret list reads again, not on every 2 s look. */
    let promptRosterFailing = false;
    f.late.prompts = {
      // Ferrets said a ferret changed state: its pane is read for a prompt on the next 2 s sweep, and no other ferret's is.
      changed: ferret => promptAsks.changed(ferret),
      // A pane is read only for a ferret Ferrets reported changed, one owed a card, or once after boot: never every tick.
      sweep: async () => {
        // The live ferrets, plus the stopped ones that still owe a task (so a stop still closes it); never every ended one.
        const sweepRoster = async (): Promise<readonly PromptRoster[]> => {
          const live = (await ferrets.list({ live: true })).map(ferret => ({
            id: ferret.id,
            name: ferret.name,
            unnamed: ferret.unnamed,
            state: ferret.state,
            ...(ferret.parent === undefined ? {} : { parent: ferret.parent }),
          }));
          const known = new Set<string>(live.map(ferret => ferret.id));
          const owed = (await promptAsks.owed()).filter(id => !known.has(id));
          const ended = await Promise.all(owed.map(async id => await ferrets.get(parseSessionId(id))));
          return [
            ...live,
            ...ended.flatMap(ferret =>
              ferret === undefined
                ? []
                : [{ id: ferret.id, name: ferret.name, unnamed: ferret.unnamed, state: ferret.state }],
            ),
          ];
        };
        await sweepRoster().then(
          async roster => {
            promptRosterFailing = false;
            await promptAsks.sweep(roster);
          },
          error => {
            if (!promptRosterFailing)
              kernel.log.warn(`conversation could not list the ferrets for their prompts: ${String(error)}`);
            promptRosterFailing = true;
          },
        );
      },
    };
    // A ferret parked on a permission prompt or a dialog is a card the owner cannot answer here: the console does.
    return {};
  },
} satisfies ConversationFeature;
