/**
 * What Loops adds to a task, through the general places (hook `places`, docs/places.md): only for a task a loop has really taken (its run is
 * active). Such a task wears a tag, its page says what the loop does, and a ferret that starts on it reads that a loop works there. A task no
 * loop took gets nothing, so tasks stay just tasks. A place is no lock: what holds the task is `board.course` (`course-source.ts`).
 */
import { placeKey, type PlaceSource, type PlaceThing } from '@ferretry/core-asks/contract';
import type { RoundRunRow } from '../../contract/index.ts';

const workText = (task: string): string =>
  [
    `A loop works on &${task} now and moves it to built when it passes.`,
    'If that loop started you, do what its own text says.',
    `Else change nothing of it by yourself: look with \`fy round show ${task}\`, or end the loop first with \`fy round stop ${task}\`.`,
  ].join('\n');

export const placesSource = (runs: {
  get(task: string): Promise<Pick<RoundRunRow, 'state'> | undefined>;
  active(): Promise<readonly Pick<RoundRunRow, 'task'>[]>;
}): PlaceSource => {
  const looped = async (thing: PlaceThing): Promise<boolean> =>
    thing.kind === 'task' && (await runs.get(thing.id))?.state === 'active';
  return {
    tags: async things => {
      const active = new Set((await runs.active()).map(run => run.task));
      return new Map(
        things
          .filter(thing => thing.kind === 'task' && active.has(thing.id))
          .map(thing => [placeKey(thing), { text: 'On a loop', means: 'A loop works on this task now' }]),
      );
    },
    segment: async thing =>
      (await looped(thing))
        ? { title: 'Loop', lines: [{ text: 'A loop works on this task now. It is built when the loop passes.' }] }
        : undefined,
    border: async (thing, reader) => (reader === 'work' && (await looped(thing)) ? workText(thing.id) : undefined),
  };
};
