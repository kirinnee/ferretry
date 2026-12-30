/** A small made-up world for the wish: tasks with a history, ferrets, what Usage answers, and the items of the owner. */
import type { AskRow } from '@ferretry/core-asks/contract/v2';
import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import { CardViewSchema, type TaskView, type TaskId } from '@ferretry/plugin-board/contract';
import type { HelperRow, TimeBetween, TimeBetweenRequest } from '@ferretry/plugin-usage/contract';
import { WishReader } from '../../daemon/lib/wish.ts';

export const HOUR = 3_600_000;
export const T0 = Date.parse('2026-11-02T08:00:00.000Z');
/** The instant `hours` after the start of the story. */
export const at = (hours: number): string => new Date(T0 + hours * HOUR).toISOString();
export const ms = (hours: number): number => T0 + hours * HOUR;

export const LEAD = 'mlead000-00000001';
export const BUILDER = 'mbuild00-00000002';
export const REVIEWER = 'mreview0-00000003';

const ferretActor = { kind: 'ferret', name: LEAD, ferret: LEAD } as const;
export const owner = { kind: 'owner' } as const;

type Step = Readonly<Record<string, unknown>> & { readonly h: number; readonly type: string };
/** Events in order, each at its hour; the lead made them unless one says who. */
export const story = (steps: readonly Step[]): readonly unknown[] =>
  steps.map(({ h, ...event }, index) => ({ seq: index + 1, at: at(h), actor: ferretActor, ...event }));

export const moved = (
  h: number,
  from: string | null,
  to: string,
  lane: string,
  extra: Record<string, unknown> = {},
): Step => ({
  h,
  type: 'staged',
  from,
  to,
  lane,
  reason: null,
  ...extra,
});

/** `facts` is the store's own field: a page of the board does not carry it. */
export const task = (id: string, { facts, ...extra }: Record<string, unknown> = {}): TaskView => ({
  ...(facts === undefined ? {} : { facts }),
  ...CardViewSchema.parse({
    format: 1,
    id,
    machineId: 'box',
    projectId: '00000000-0000-4000-8000-000000000001',
    laneId: 'new',
    lane: 'new',
    work: { kind: 'make', stage: 'triage' },
    badges: [],
    kind: 'feature',
    title: id,
    summary: '',
    ask: { text: 'a bigger button', source: `session:${LEAD}` },
    clarifications: [],
    premise: '',
    context: '',
    terms: [],
    brief: '',
    owner: LEAD,
    assignee: null,
    parent: null,
    dependsOn: [],
    blocked: null,
    dropped: null,
    links: { prs: [], branch: null, commits: [], docs: [] },
    files: [],
    order: null,
    createdAt: at(0),
    createdBy: ferretActor,
    history: story([{ h: 0, type: 'created', laneId: 'new' }]),
    lastTouchedAt: at(0),
    touchedBy: LEAD,
    activity: 'active',
    rollup: {
      children: 0,
      byCategory: { backlog: 0, active: 0, shipped: 0, verify: 0, closed: 0 },
      active: 0,
      lastTouchedAt: null,
    },
    openAsks: [],
    blockedBy: [],
    blocks: [],
    shippedIn: null,
    askedBy: 'person',
    ...extra,
  }),
});

/** Asked at 0, given to the builder at 1, built at 5, done at 8. */
export const builtTask = (id: string, extra: Record<string, unknown> = {}): TaskView =>
  task(id, {
    laneId: 'done',
    lane: 'done',
    work: { kind: 'make', stage: 'done' },
    assignee: BUILDER,
    history: story([
      { h: 0, type: 'created', laneId: 'new' },
      moved(0.5, 'triage', 'work', 'ready'),
      { h: 1, type: 'assigned', from: null, to: BUILDER },
      moved(5, 'work', 'built', 'built'),
      moved(8, 'built', 'done', 'done'),
    ]),
    ...extra,
  });

export const ferret = (id: string, extra: Record<string, unknown> = {}): FerretSummary =>
  ferretSummary({ id, name: `name of ${id.slice(0, 6)}`, createdAt: at(-10), stateAt: at(0), ...extra });

const spend = (usdMicros: number | null) => ({
  usdMicros,
  inputTokens: 100,
  cachedInputTokens: 1_000,
  outputTokens: 10,
});

/** What a ferret did, for the fake Usage: spans and turns by the hour. The windows are cut as the real one cuts them. */
interface Did {
  readonly spans?: readonly (readonly [TimeBetween['spans'][number]['kind'], number, number])[];
  readonly turns?: readonly (readonly [number, number | null])[];
  readonly older?: TimeBetween['older'];
  readonly status?: TimeBetween['status'];
  readonly note?: string;
  readonly costWhy?: string;
}

export interface World {
  readonly tasks: readonly TaskView[];
  /** The ones below the first task; the rest are other tasks. */
  readonly below?: readonly string[];
  /** The archived ones: said only to who asks for them. */
  readonly gone?: readonly string[];
  /** How many below it cannot be read. */
  readonly unread?: number;
  readonly ferrets?: readonly FerretSummary[];
  readonly did?: Readonly<Record<string, Did>>;
  readonly helpers?: readonly HelperRow[];
  readonly asks?: readonly { readonly row: AskRow; readonly full?: unknown; readonly agenda?: unknown }[];
  readonly usageOff?: boolean;
  readonly cut?: boolean;
  /** Asks answers "busy". */
  readonly asksBusy?: boolean;
  /** The hour it is now. */
  readonly now: number;
}

export const reader = (world: World): { readonly wishes: WishReader; readonly asked: TimeBetweenRequest[] } => {
  const asked: TimeBetweenRequest[] = [];
  const [first] = world.tasks;
  const wishes = new WishReader({
    nowMs: () => ms(world.now),
    board: () => ({
      card: async id => world.tasks.find(each => each.id === id),
      family: async (id, options) =>
        first?.id !== id
          ? undefined
          : {
              task: first,
              below: world.tasks.filter(
                each => world.below?.includes(each.id) && (options?.gone === true || !world.gone?.includes(each.id)),
              ),
              cut: world.cut === true,
              ...(world.unread === undefined ? {} : { unread: world.unread }),
            },
      tasksOf: async (names, options) => ({
        tasks: world.tasks.filter(
          each =>
            (options?.gone !== undefined || !world.gone?.includes(each.id)) &&
            ((names as readonly string[]).includes(each.owner) ||
              (names as readonly string[]).includes(each.assignee ?? '')),
        ),
        cut: false,
      }),
    }),
    ferrets: { get: async id => (world.ferrets ?? []).find(each => each.id === id) },
    asks: {
      find: async ({ in: scope }: { readonly in: string }) => {
        if (world.asksBusy === true) throw new Error('busy');
        return {
          rows: (world.asks ?? []).flatMap(({ row }) =>
            scope === `ferret:${row.from ?? ''}` || (row.about.kind === 'task' && scope === `task:${row.about.ref}`)
              ? [row]
              : [],
          ),
          next: null,
          counts: {},
        };
      },
      show: async (id: string) => (world.asks ?? []).find(({ row }) => row.id === id)?.full,
      readAgenda: async (id: string) => (world.asks ?? []).find(({ row }) => row.id === id)?.agenda,
    } as never,
    usage: () =>
      world.usageOff === true
        ? undefined
        : {
            helpersUnder: async () => ({ helpers: world.helpers ?? [], cut: world.cut === true }),
            timeBetween: async requests => {
              asked.push(...requests);
              return requests.map(({ ferret: id, windows }): TimeBetween => {
                const did = world.did?.[id] ?? {};
                return {
                  ferret: id,
                  status: did.status ?? 'read',
                  ...(did.note === undefined ? {} : { note: did.note }),
                  ...(did.costWhy === undefined ? {} : { costWhy: did.costWhy }),
                  ...(did.older === undefined ? {} : { older: did.older }),
                  spans: windows.flatMap(window =>
                    (did.spans ?? []).flatMap(([kind, a, b]) => {
                      const from = Math.max(ms(a), window.from);
                      const to = Math.min(ms(b), window.to);
                      return to > from ? [{ kind, from, to }] : [];
                    }),
                  ),
                  turns: (did.turns ?? []).flatMap(([h, usdMicros]) =>
                    windows.some(({ from, to }) => ms(h) >= from && ms(h) < to)
                      ? [{ at: ms(h), ...spend(usdMicros) }]
                      : [],
                  ),
                };
              });
            },
          },
  });
  return { wishes, asked };
};

export const F1 = 'F1' as TaskId;
export const askRow = (id: string, h: number, extra: Record<string, unknown> = {}): AskRow =>
  ({
    id,
    ref: `^${id}`,
    type: 'approval',
    state: 'answered',
    title: 'Is it right?',
    urgency: 'normal',
    waiting: 'no',
    about: { kind: 'task', ref: 'F1' },
    from: LEAD,
    raisedBy: 'ferret',
    at: at(h),
    ...extra,
  }) as unknown as AskRow;
