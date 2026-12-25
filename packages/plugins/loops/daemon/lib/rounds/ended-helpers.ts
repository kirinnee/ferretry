import type { RoundRunRow } from '../../../contract/index.ts';
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';
import { HELPERS_LINE } from './ended-leads.ts';
import { clip } from './lead-words.ts';
import type { OutboxEntry } from './ledger.ts';
import type { LivingFerret } from './run-family.ts';

/**
 * Which helpers stop with a loop, told in the same write as its end: a short line to the lead, and a note on the task with every name and
 * folder. Nobody to stop: no line.
 */
export const helpersLines = (
  run: Pick<RoundRunRow, 'task' | 'lead'>,
  { round, visit }: Pick<OutboxEntry, 'round' | 'visit'>,
  helpers: readonly Pick<LivingFerret, 'name' | 'folder'>[],
): readonly OutboxEntry[] => {
  if (helpers.length === 0) return [];
  const line = { round, visit, terminal: true, recipient: run.lead } as const;
  const names = helpers.map(each => each.name).join(', ');
  const text = `The loop is over, so the ferrets its workers started stop too: ${clip(names, 80)}. What they wrote is kept: see the notes of ${run.task}. To go on with one: ${SHOWN_COMMANDS.ferretResume()} (a message does not start it).`;
  const named = helpers
    .map(each => (each.folder === undefined ? each.name : `${each.name} (${each.folder})`))
    .join(', ');
  const all = `The ferrets that stopped with the loop, and their folders: ${named}. What they wrote in the loop’s own folder is kept with the build; a folder of their own stays.`;
  return [
    { ...line, kind: HELPERS_LINE, message: { type: 'text', text, note: false, wake: true } },
    { ...line, kind: 'helpers-note', message: { type: 'text', text: all, note: true, wake: false } },
  ];
};
