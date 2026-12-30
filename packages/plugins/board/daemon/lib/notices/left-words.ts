/**
 * WHAT THE OWNER IS LEFT WITH ABOUT A PULL REQUEST (docs/board.md "The program raises nothing by itself"). A pull request waits for a ferret first, then for its
 * lead (`service.ts`); what is left after that is no item of the owner's agenda any more: it stands on the pull request's TASK, where he reads it, as one
 * word for the one road that goes straight to its end (`one-road.ts`, `forNobody`). A pull request that names no task stands nowhere of the Board's: GitHub
 * shows it, and the count of those is said once in the log.
 */
import type { TaskId } from '../../../contract/index.ts';
import type { RoadWord } from '../work/one-road.ts';
import type { OwnerItem, OwnerLine } from './service.ts';

/** The first word of the key, as the door asks for it. */
export const PULL_KIND = 'pull-notices';

export interface LeftPorts {
  /** Puts a line on the task: what the list says, what he reads there. Twice must be as once. */
  readonly leave: (task: TaskId, line: string, toRead: string, key: string) => Promise<void>;
  /** Hands one word to the end of the road at once. Rejects when it did not go through, so that it comes again. */
  readonly hand: (word: RoadWord) => Promise<void>;
  readonly warn: (message: string) => void;
}

const shortLine = (about: OwnerItem['about'], line: OwnerLine): string =>
  about === 'merge' ? `${line.name} waits for your merge` : `${line.name} waits: no ferret took it`;

/** One word for a line of what is left. A new line, or the same one that came again later, is an occasion of its own. */
export const wordFor = (
  about: OwnerItem['about'],
  line: OwnerLine,
  task: TaskId,
  ports: Pick<LeftPorts, 'leave'>,
): RoadWord => {
  const key = `${PULL_KIND}:${about}:${line.url}:${String(Date.parse(line.at))}`;
  return {
    task,
    key,
    since: line.at,
    ferret: 'nobody',
    what: line.line,
    line: line.line,
    leadLine: async () => line.line,
    forNobody: true,
    settled: async () => false,
    leave: async () => await ports.leave(task, shortLine(about, line), line.line, key),
  };
};

/**
 * Puts everything that is left on its task. `false`: some of it did not go through, and the next beat tries again; what went through is not put twice.
 */
export const leaveOnTasks = async (items: readonly OwnerItem[], ports: LeftPorts): Promise<boolean> => {
  let through = true;
  let without = 0;
  for (const item of items)
    for (const line of item.lines) {
      if (line.task === undefined) {
        without += 1;
        continue;
      }
      try {
        await ports.hand(wordFor(item.about, line, line.task, ports));
      } catch (error) {
        through = false;
        ports.warn(`what is left about ${line.name} could not be put on its task yet: ${String(error)}`);
      }
    }
  if (without > 0)
    ports.warn(
      `${String(without)} pull request(s) name no task: the Board has no place to leave what is left about them`,
    );
  return through;
};
