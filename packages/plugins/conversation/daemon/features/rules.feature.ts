import { carriedNoteId, RULES_NOTES } from '@ferretry/core-mailbox/contract';
import { parseSessionId } from '../seams/ferret-id.ts';
import type { ConversationFeature } from './types.ts';

/**
 * FERRETRY'S OWN RULES WERE REWORDED WHILE FERRETS RAN (an update): each living one is told once, by a line under the next message it gets anyway
 * (docs/launch-settings.md, "Instructions that changed since the launch"). Looked at once after every start of the program, because only an update
 * changes the words. No turn starts and nobody is woken; one that has ended reads them when it starts again.
 */
export default {
  id: 'rules',
  register: ({ kernel, ferrets, mailbox }) => {
    kernel.jobs.add({
      id: 'changed-rules',
      schedule: { onceAfterStart: true },
      run: async signal => {
        for (const { id } of await ferrets.list({ live: true })) {
          if (signal.aborted) return;
          try {
            await ferrets.tellChangedRules?.(id, async change => {
              const kept = await mailbox.send(
                parseSessionId(id),
                { kind: 'agenda', delivery: 'with-next' },
                { message: RULES_NOTES.changed, sendId: carriedNoteId(`rules-${id}`, change) },
              );
              if (!kept.ok)
                kernel.log.warn(
                  `conversation could not leave ${id} the line about changed rules: ${kept.error.message}`,
                );
              return kept.ok;
            });
          } catch (error) {
            kernel.log.warn(`conversation could not look whether the rules of ${id} changed: ${String(error)}`);
          }
        }
        // The program serves before a slow computer has read every ferret, and this look is the only one until the next start. So it fails here, and a job that
        // fails is run again by itself; those told already are not told twice. Behind the loop: a record that can never be read keeps the line from nobody else.
        if ((await ferrets.rosterComplete?.()) === false) throw new Error('not every ferret is read yet');
      },
    });
    return undefined;
  },
} satisfies ConversationFeature;
