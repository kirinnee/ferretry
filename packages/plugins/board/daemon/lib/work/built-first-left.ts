/** What stands on a task whose ferret built something nobody planned or looked at, and has stopped (`built-first-service.ts`). */
import type { Task } from '../../../contract/index.ts';
import type { BuiltFirst, CaseFacts } from './built-first.ts';
import type { RoadWord } from './one-road.ts';

/** A ferret that has stopped is not started for this: it costs a turn, and nobody has anything to decide. One above it hears it, else it stands on the task. */
export const builtFirstWord = (
  entry: string,
  task: Task,
  kind: BuiltFirst,
  name: string,
  facts: Pick<CaseFacts, 'noRounds'>,
): Omit<RoadWord, 'leave'> => {
  const { line, toRead } = builtFirstLeft(kind, name, facts);
  return {
    ...{ task: task.id, key: entry, since: task.createdAt, ferret: task.assignee ?? task.owner },
    what: `it was built ${facts.noRounds === 'off' ? 'with no plan' : 'and nobody looked at it'}, and its ferret has stopped`,
    line: '',
    leadLine: async () => `&${task.id} (${task.title}): ${line} ${toRead.replaceAll('\n\n', ' ')}`,
    startsNobody: true,
    onlyToRead: true,
    settled: async () => false,
  };
};

export const builtFirstLeft = (
  kind: BuiltFirst,
  name: string,
  facts: Pick<CaseFacts, 'noRounds'>,
): { readonly line: string; readonly toRead: string } => {
  // Loops off: what is missing is a plan, and nothing here may say a second look is possible.
  const off = facts.noRounds === 'off';
  return {
    line: `${name} built something ${off ? 'with no plan you said yes to' : 'that nobody reviewed'}.`,
    toRead: [
      kind === 'before'
        ? `${name} changed files in its folder, but the task has no plan${off ? ' yet' : ' you said yes to'}.`
        : 'Your yes to the plan stands, but its rounds were never started.',
      `${name} has stopped, so the Board could not send it back. What was written is still there.`,
      `Nothing is asked of you. Start ${name} again from its page, or ask another ferret to take the task over.`,
    ].join('\n\n'),
  };
};
