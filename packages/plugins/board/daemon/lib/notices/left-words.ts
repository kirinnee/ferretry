/**
 * WHAT THE OWNER IS LEFT WITH ABOUT A PULL REQUEST (docs/board.md "The program raises nothing by itself"). A pull request waits for a ferret first, then for its
 * lead (`service.ts`); what is left after that is no item of the owner's agenda any more: it stands on the pull request's TASK, where he reads it.
 *
 *   - What no ferret took was told to both already: its line goes to the task at once (`forNobody`).
 *   - What only waits for the owner's merge goes the road like everything else: its ferret hears it once (whoever runs, never started for a mere line), then
 *     its lead, then the task. A line that names an item of its lead's own is no word at all: that item asks it.
 *   - A pull request that names no task has no task to stand on: its ferret hears it once, with no start. Only a ferret that is gone loses it, and that is
 *     said in the log.
 *
 * A line that is true no more (merged, taken, or its question answered) is taken off the task again: `over`.
 */
import type { TaskId } from '../../../contract/index.ts';
import type { RoadEnd, RoadWord } from '../work/one-road.ts';
import type { OwnerItem, OwnerLine } from './service.ts';

/** The first word of the key, as the door asks for it. */
const PULL_KIND = 'pull-notices';

export interface LeftPorts {
  /** Puts a line on the task: what the list says, what he reads there. Twice must be as once. */
  readonly leave: (task: TaskId, line: string, toRead: string, key: string) => Promise<void>;
  /** Hands one word to the end of the road at once. Rejects when it did not go through, so that it comes again. */
  readonly hand: (word: RoadWord) => Promise<void>;
  /** One look along the road. */
  readonly look: (words: readonly RoadWord[]) => Promise<ReadonlyMap<string, RoadEnd>>;
  /** Ends every mark of a task that says one line of `mine` and nothing else, unless the task is in `still`. */
  readonly over: (mine: (line: string) => boolean, still: ReadonlySet<string>, why: string) => Promise<void>;
  /** How many pull requests have no task and no ferret at all: only the owner can hear of them, and their old item stays open. */
  readonly nobody?: (count: number) => void;
  /** Tells a ferret once for this key, with no start. */
  readonly tell: (ferret: string, text: string, key: string) => Promise<void>;
  readonly warn: (message: string) => void;
}

const MERGE_END = ' waits for your merge';
const NOBODY_END = ' waits: no ferret took it';
const shortLine = (about: OwnerItem['about'], line: OwnerLine): string =>
  `${line.name}${about === 'merge' ? MERGE_END : NOBODY_END}`;

/** Whether a mark says one of these lines and nothing else. */
const isMerge = (line: string): boolean => line.endsWith(MERGE_END);
const isNobody = (line: string): boolean => line.endsWith(NOBODY_END);

const keyOf = (about: OwnerItem['about'], line: OwnerLine): string =>
  `${PULL_KIND}:${about}:${line.url}:${String(Date.parse(line.at))}`;

/** What the ferret reads of a pull request that waits for the owner's merge: a plain line, nothing for it to take. */
const forFerret = (line: OwnerLine): string =>
  `${line.line} It waits for the owner's merge, which is not yours to do: nothing is asked of you, unless something holds it that is yours.`;

/** One word for a line of what is left. A new line, or the same one that came again later, is an occasion of its own. */
const wordFor = (
  about: OwnerItem['about'],
  line: OwnerLine,
  task: TaskId,
  lead: string | undefined,
  ports: Pick<LeftPorts, 'leave'>,
): RoadWord => ({
  task,
  key: keyOf(about, line),
  since: line.at,
  // A merge is told to its ferret first; what no ferret took was told to both.
  ferret: lead ?? 'nobody',
  what: line.line,
  line: about === 'merge' ? forFerret(line) : line.line,
  leadLine: async () => (about === 'merge' ? forFerret(line) : line.line),
  ...(about === 'merge' && lead !== undefined ? { startsNobody: true as const } : { forNobody: true as const }),
  settled: async () => false,
  leave: async () => await ports.leave(task, shortLine(about, line), line.line, keyOf(about, line)),
});

/**
 * Puts everything that is left on its task, and takes off what is true no more. `false`: some of it did not go through (or a ferret is still being told), and
 * the next beat tries again; what went through is not put twice. `isEarly`: right after a start nobody knows yet who keeps the list of what no ferret
 * took, so its marks stay as they stand.
 */
export const leaveOnTasks = async (
  items: readonly OwnerItem[],
  isEarly: boolean,
  ports: LeftPorts,
): Promise<boolean> => {
  let through = true;
  let nobodyHolds = 0;
  const handed: RoadWord[] = [];
  const looked: RoadWord[] = [];
  const still = new Set<string>();
  for (const item of items)
    for (const line of item.lines) {
      if (line.task === undefined) {
        // No task to stand on: its ferret hears it once, with no start.
        if (item.about === 'merge' && item.lead !== undefined)
          try {
            await ports.tell(item.lead, forFerret(line), `pull-merge-no-task.${keyOf(item.about, line)}`);
          } catch (error) {
            through = false;
            ports.warn(`a pull request that names no task could not be told to its ferret yet: ${String(error)}`);
          }
        else {
          nobodyHolds += 1;
          ports.warn(
            `a pull request (${line.name}) names no task and no ferret: its old item stays open for the owner`,
          );
        }
        continue;
      }
      still.add(line.task);
      const word = wordFor(item.about, line, line.task, item.lead, ports);
      (word.forNobody === true ? handed : looked).push(word);
    }
  for (const word of handed)
    try {
      await ports.hand(word);
    } catch (error) {
      through = false;
      ports.warn(`what is left about ${word.what.slice(0, 60)} could not be put on its task yet: ${String(error)}`);
    }
  if (looked.length > 0)
    try {
      const ends = await ports.look(looked);
      if ([...ends.values()].includes('waiting')) through = false;
    } catch (error) {
      through = false;
      ports.warn(`a pull request that waits for a merge could not be told yet: ${String(error)}`);
    }
  ports.nobody?.(nobodyHolds);
  try {
    await ports.over(line => isMerge(line) || (!isEarly && isNobody(line)), still, 'it is true no more');
  } catch (error) {
    through = false;
    ports.warn(`what is true no more about pull requests could not be taken off its task yet: ${String(error)}`);
  }
  return through;
};
