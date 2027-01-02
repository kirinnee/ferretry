import { type AskId, type AsksApiV2, type HeldItem, topicReference } from '@ferretry/core-asks/contract/v2';
import { type BoardApi, BoardQuerySchema, type TaskView, workLaneName } from '@ferretry/plugin-board/contract';
import type { MapLine, MapSection } from '../line.ts';
import { type MapAsk, type MapSource, stepOf } from '../source.ts';

/** The most pages of tasks one map reads; past them the rest is a number. */
const TASK_PAGES = 5;
const TASKS_A_PAGE = 100;

const firstLine = (text: string): string =>
  text
    .split('\n')
    .find(line => line.trim() !== '')
    ?.trim() ?? '';
const atOf = (instant: string | null | undefined): number | undefined => {
  const at = instant === null || instant === undefined ? Number.NaN : Date.parse(instant);
  return Number.isNaN(at) ? undefined : at;
};

/** A task's own status holds its next step: it is the Board's, and the map keeps no second one. */
const taskLine = (task: TaskView): MapLine => {
  const waits = [
    ...task.blockedBy.map(({ id }) => id),
    ...(task.blocked === null ? [] : [task.blocked.reason]),
    ...(task.openAsks.length === 0 ? [] : ['the owner']),
  ].join(', ');
  const next = firstLine(task.progress?.next ?? '').replace(/^(?:[-*]|\d+[.)])\s+/u, '');
  const touched = atOf(task.lastTouchedAt) ?? atOf(task.createdAt);
  return {
    id: task.id,
    name: task.title,
    state: [workLaneName(task.laneId)],
    ...(waits === '' ? {} : { waits }),
    next: next === '' ? null : { text: next },
    ...(touched === undefined ? {} : { touched }),
  };
};

/** Every open task a ferret holds, read a page at a time. */
async function tasksHeld(board: BoardApi, ferret: string): Promise<{ tasks: readonly TaskView[]; more: boolean }> {
  const tasks: TaskView[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < TASK_PAGES; page += 1) {
    const read = await board.cardsPage(
      BoardQuerySchema.parse({
        ferret,
        state: 'open',
        limit: TASKS_A_PAGE,
        ...(cursor === undefined ? {} : { cursor }),
      }),
    );
    tasks.push(...read.cards);
    if (read.nextCursor === null) return { tasks, more: false };
    cursor = read.nextCursor;
  }
  return { tasks, more: true };
}

export const taskSource = (board: () => BoardApi | undefined): MapSource => ({
  kind: 'TASK',
  async read({ ferret }) {
    const now = board();
    if (now === undefined) return undefined;
    const { tasks, more } = await tasksHeld(now, ferret);
    return {
      kind: 'TASK',
      lines: tasks.map(taskLine),
      ...(more ? { more: 'more than these: `fy board --mine` lists them' } : {}),
    };
  },
});

const itemLine = ({ id, title, state, waiting, at }: HeldItem, { own }: MapAsk): MapLine => {
  const touched = atOf(at);
  const step = stepOf(own, id);
  const mine = state === 'answered' || waiting === 'ferret';
  return {
    id,
    name: title,
    ...(state === 'answered' ? { state: ['answered by the owner, not closed by you'] } : {}),
    ...(mine ? { waits: 'you' } : { waits: waiting === 'snoozed' ? 'owner, later' : 'owner' }),
    // What waits for the ferret should say what comes next; what waits for the owner says so already.
    ...(step === undefined ? (mine ? { next: null } : {}) : { next: step }),
    ...(touched === undefined ? {} : { touched }),
  };
};

type Held = NonNullable<AsksApiV2['heldWork']>;

/** Topics and items come out of one read; each kind is a source of its own, so the map can name either. */
export function askSources(held: Held | undefined): readonly MapSource[] {
  if (held === undefined) return [];
  // Both are asked in the same build: one read serves them.
  const reads = new WeakMap<MapAsk, ReturnType<Held>>();
  const readFor = (ask: MapAsk): ReturnType<Held> => {
    const known = reads.get(ask);
    if (known !== undefined) return known;
    const read = held(ask.ferret);
    reads.set(ask, read);
    return read;
  };
  return [
    {
      kind: 'TOPIC',
      async read(ask): Promise<MapSection | undefined> {
        const { topics, moreTopics } = await readFor(ask);
        if (topics === undefined) return undefined;
        return {
          kind: 'TOPIC',
          lines: topics.map(({ id, title, updatedAt, openItems }): MapLine => {
            const touched = atOf(updatedAt);
            return {
              // A topic is written `#T12` in a sentence and `T12` in a command.
              id: topicReference(id as AskId).replace(/^#/u, ''),
              name: title,
              ...(openItems === 0 ? {} : { state: [`${openItems} open ${openItems === 1 ? 'item' : 'items'}`] }),
              next: stepOf(ask.own, topicReference(id as AskId).replace(/^#/u, '')) ?? null,
              ...(touched === undefined ? {} : { touched }),
              canRest: true,
            };
          }),
          ...(moreTopics === true ? { more: 'more than these: `fy topic ls` lists them', cut: true as const } : {}),
        };
      },
    },
    {
      kind: 'ITEM',
      async read(ask): Promise<MapSection> {
        const { items, standing } = await readFor(ask);
        return {
          kind: 'ITEM',
          lines: [
            ...items.map(item => itemLine(item, ask)),
            ...standing.map(({ id, title, of }) => ({
              id,
              name: title,
              state: [`asked on an item of ${of}`],
              waits: 'owner',
            })),
          ],
        };
      },
    },
  ];
}
