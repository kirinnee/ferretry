/**
 * THE PAGE OF AN ITEM, as the app reads it and acts on it (plan 5, "the parts of the new item"). An item written with a type carries a
 * `page` beside `agenda` on `GET /v1/agendas/:id` (type, the parts left out, tabs, steps, sections and the owner's ticks). This file is PURE
 * and reads that page LOOSELY: a page open before a daemon update must never refuse a whole answer for a key it does not know, so every
 * object here is a plain `z.object` and an unknown key is ignored, never an error. An agenda without a readable `page` is not an item.
 *
 * It also holds the one call the page makes of its own: his tick on a step (`PUT /v1/agendas/:id/ticks`), which moves no version and is
 * never an answer.
 */

import { z } from 'zod';
import { findReferences } from '@ferretry/app/references/grammar';
import { ITEM_WORK_SHOWN, itemWords, type OverviewLine } from '@ferretry/core-asks/contract/v2';
import type { TaskDocument, TaskDocumentNamed } from '../../contract/slots.ts';
import { type AgendaCall, agendaCall, DaemonResponseError, requestIdHeaders } from './agenda-call.ts';
import type { AgendaRound, AgendaRoundReply } from './agenda-round.ts';

/** `PUT` one tick: a step of the current round, done or not. The owner only. */
export const ITEM_TICKS = 'PUT /v1/agendas/:id/ticks';

const StepSchema = z.object({ id: z.string(), text: z.string(), detail: z.string().optional() });

const SectionSchema = z.object({ id: z.string(), title: z.string(), body: z.string() });

const TabSchema = z.object({
  id: z.string(),
  title: z.string().optional(),
  body: z.string().optional(),
  fromTopic: z.string().optional(),
  fromWork: z.string().optional(),
  fromRequest: z.string().optional(),
  task: z.string().optional(),
});

const PageSchema = z.object({
  type: z.enum(['todo', 'choice', 'form', 'long-form', 'got-it']),
  overview: z
    .array(z.object({ label: z.string(), text: z.string(), more: z.string().optional() }))
    .optional()
    .catch(undefined),
  // The parts of an item stored before: its words are made of them (`itemWords`).
  need: z.string().optional(),
  basis: z.string().optional(),
  around: z.string().optional(),
  idea: z.literal(true).optional().catch(undefined),
  leftOut: z.array(z.string()).default([]),
  // Read tab by tab: a tab this app does not know is named, never dropped, and never refuses the page.
  tabs: z.array(z.unknown()).default([]),
  steps: z.array(StepSchema).optional(),
  sections: z.array(SectionSchema).optional(),
  ticks: z
    .object({ round: z.number(), at: z.string().optional(), done: z.record(z.string(), z.string()).default({}) })
    .optional(),
});

/** What of a task a tab can show. The words a ferret may name are its item's own contract (`ITEM_WORK_SHOWN`). */
export type WorkShown = TaskDocument | 'result' | 'cards';
const isWorkShown = (word: string): word is (typeof ITEM_WORK_SHOWN)[number] =>
  (ITEM_WORK_SHOWN as readonly string[]).includes(word);

/** One tab of an item, by what it shows. */
export type ItemTab =
  | { readonly kind: 'own'; readonly id: string; readonly title: string; readonly body: string }
  | { readonly kind: 'topic'; readonly id: string; readonly topicTab: string }
  | {
      readonly kind: 'work';
      readonly id: string;
      readonly work: WorkShown;
      readonly task: string;
      /** What the Board calls it, for one the item shows by itself. */
      readonly name?: string;
    }
  /** A Request that waits for him, by its number: the shell's one card draws it. */
  | { readonly kind: 'request'; readonly id: string; readonly request: string }
  /** A tab of a kind a newer daemon wrote: the page says so instead of hiding that it exists. */
  | { readonly kind: 'unknown'; readonly id: string; readonly title?: string };

type ItemType = z.infer<typeof PageSchema>['type'];

/** What the page draws of an item's page. */
export interface ItemPageView {
  readonly type: ItemType;
  /** The cards over the tabs as its ferret picked them, three at most (`itemTop` says what is drawn). */
  readonly overview: readonly OverviewLine[];
  /** The ferret wrote `now` itself; else its words come from the parts of an item of before. */
  readonly written: boolean;
  /** The first tab, whole. */
  readonly now: string;
  /** What is needed: the last paragraph of `now`, which the page draws over the answers. Absent on a Got it, which only tells. */
  readonly need?: string | undefined;
  /** `now` without `need`: what stands above it. */
  readonly told: string;
  readonly leftOut: ReadonlySet<string>;
  readonly tabs: readonly ItemTab[];
  readonly steps: readonly { readonly id: string; readonly text: string; readonly detail?: string | undefined }[];
  readonly sections: readonly { readonly id: string; readonly title: string; readonly body: string }[];
  /** The round his ticks belong to, and the ids ticked (empty when the stored ticks are for another round). */
  readonly ticksRound: number | undefined;
  readonly done: ReadonlySet<string>;
}

const tabOf = (raw: unknown): ItemTab | undefined => {
  const parsed = TabSchema.safeParse(raw);
  if (!parsed.success) {
    const loose = raw as { readonly id?: unknown; readonly title?: unknown } | null;
    return typeof loose?.id === 'string'
      ? { kind: 'unknown', id: loose.id, ...(typeof loose.title === 'string' ? { title: loose.title } : {}) }
      : undefined;
  }
  const tab = parsed.data;
  if (tab.fromTopic !== undefined) return { kind: 'topic', id: tab.id, topicTab: tab.fromTopic };
  if (tab.fromRequest !== undefined) return { kind: 'request', id: tab.id, request: tab.fromRequest };
  if (tab.fromWork !== undefined)
    return isWorkShown(tab.fromWork) && tab.task !== undefined
      ? { kind: 'work', id: tab.id, work: tab.fromWork, task: tab.task }
      : { kind: 'unknown', id: tab.id, ...(tab.title === undefined ? {} : { title: tab.title }) };
  if (tab.title !== undefined && tab.body !== undefined)
    return { kind: 'own', id: tab.id, title: tab.title, body: tab.body };
  return { kind: 'unknown', id: tab.id, ...(tab.title === undefined ? {} : { title: tab.title }) };
};

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Where one round of a long form keeps what he half-typed: one place a machine, an item and a round. */
export const itemDraftKey = (daemon: string, id: string, round: number): string => `${daemon}/${id}/item/${round}`;

/**
 * All that a round asks, in one word: another one is another question. His own ticks, the thread, the links and a time it was put off to are no part of it.
 */
export const askedOf = (
  title: string,
  read: {
    readonly agenda: object;
    readonly action: unknown;
    readonly request?: { readonly match?: unknown } | undefined;
  },
): string => {
  const { premise, whereWeAre, context } = read.agenda as Partial<AgendaRound['agenda']>;
  const page = itemPageOf(read);
  return JSON.stringify([
    title,
    premise,
    whereWeAre,
    context,
    read.action,
    read.request?.match,
    page?.overview,
    page?.now,
    page?.tabs,
    page?.steps,
    page?.sections,
  ]);
};

/** The round an agenda is in now: the thread's length (the first round is 1). */
export const currentRound = (read: Pick<AgendaRound, 'agenda'>): number => read.agenda.rounds.length;

/**
 * The item page of one read of an agenda, or `undefined` when it has none (an old agenda, or a page this app cannot read): the page then
 * draws its old round view.
 */
export const itemPageOf = (read: unknown): ItemPageView | undefined => {
  if (typeof read !== 'object' || read === null) return undefined;
  const { page: raw, agenda } = read as {
    readonly page?: unknown;
    readonly agenda?: { readonly premise?: unknown; readonly whereWeAre?: unknown };
  };
  if (raw === undefined) return undefined;
  const parsed = PageSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const page = parsed.data;
  const { overview, now, need } = itemWords({
    premise: textOf(agenda?.premise),
    whereWeAre: textOf(agenda?.whereWeAre),
    page,
  });
  // A Got it of today only tells: its last paragraph is a part of the answer. One of before may name a need of its own.
  const asked = page.type === 'got-it' && page.overview !== undefined ? undefined : need;
  const ticks = page.ticks;
  const steps = new Set((page.steps ?? []).map(step => step.id));
  return {
    type: page.type,
    overview,
    written: page.overview !== undefined,
    now,
    need: asked,
    told: asked !== undefined && now.endsWith(asked) ? now.slice(0, -asked.length).trimEnd() : now,
    leftOut: new Set(page.leftOut),
    tabs: page.tabs.flatMap(tab => tabOf(tab) ?? []),
    steps: page.steps ?? [],
    sections: page.sections ?? [],
    ticksRound: ticks?.round,
    // His ticks carry into the next round when the step and its words are the same, so they are drawn as the read gives them: the stored
    // round is the current one.
    done: new Set(ticks === undefined ? [] : Object.keys(ticks.done).filter(id => steps.has(id))),
  };
};

/**
 * WHETHER A PART IS DRAWN, in every place that draws an item: a part named in the page's `leftOut` is not (no heading, no stand-in words
 * the plain version carries for an older app). An agenda with no item page draws every part, as it always did.
 */
export const partShown = (page: ItemPageView | undefined, part: 'tabs'): boolean =>
  page === undefined || !page.leftOut.has(part);

/** The topic an agenda is on (its `from-topic` tabs are that topic's pages), read from the same body. */
export const topicOf = (read: unknown): string | undefined => {
  const topic = (read as { readonly agenda?: { readonly topic?: unknown } } | null)?.agenda?.topic;
  return typeof topic === 'string' ? topic : undefined;
};

/** "2 of 5 done". */
export const doneCount = (steps: readonly { readonly id: string }[], isDone: (id: string) => boolean): string =>
  `${steps.filter(step => isDone(step.id)).length} of ${steps.length} done`;

/**
 * The reply that finishes a to-do. One step is an ordinary got-it (the round's action is `got-it`); two or more are the one pick-many field
 * `steps`, naming the steps that are done by their words. Nothing is invented: a step not ticked is not in the list.
 */
export const todoReply = (
  action: AgendaRound['action'],
  steps: readonly { readonly id: string; readonly text: string }[],
  done: ReadonlySet<string>,
): AgendaRoundReply =>
  action.type === 'form'
    ? { type: 'form', values: { steps: steps.filter(step => done.has(step.id)).map(step => step.text) } }
    : { type: 'got-it' };

/** What a tick says: this step of this round is done, or not. */
export interface Tick {
  readonly round: number;
  readonly step: string;
  /** The step's words EXACTLY as the screen drew them: the daemon refuses the tick when the step reads otherwise now. */
  readonly text: string;
  readonly done: boolean;
}

/** Sends one tick under its own request id. A refusal is the daemon's own sentence (`DaemonResponseError`). */
export const tickItem = async (client: AgendaCall, id: string, tick: Tick): Promise<void> => {
  await agendaCall(client, ITEM_TICKS, { params: { id }, body: tick, headers: requestIdHeaders() });
};

/** The daemon says the step's words are not the ones that were drawn (a rewrite came first): read again, do not retry the tick. */
export const isStaleTick = (failure: unknown): boolean =>
  failure instanceof DaemonResponseError &&
  failure.status === 409 &&
  (failure.code === 'stale' || failure.code === 'ask_changed');

/** The sentence a refused or lost tick leaves on the page. */
export const tickRefusal = (failure: unknown): string =>
  isStaleTick(failure)
    ? 'This step has changed. The list is read again.'
    : failure instanceof DaemonResponseError && failure.status >= 400 && failure.message !== ''
      ? `That tick was not kept: ${failure.message}`
      : 'No answer from the machine, so the tick may not be kept. The list is read again.';

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Every text in a value, however deep: what a round asks is another shape for each kind of answer. */
const textsIn = (value: unknown): readonly string[] =>
  typeof value === 'string'
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(textsIn)
      : isRecord(value)
        ? Object.values(value).flatMap(textsIn)
        : [];

/** A text without its code and its links: a task named there is an example or an address, not what the item speaks of. */
const plainWords = (text: string): string => {
  let fence = '';
  const lines = text.split('\n').filter(line => {
    const mark = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1] ?? '';
    if (fence === '') {
      fence = mark;
      return mark === '';
    }
    if (mark.startsWith(fence)) fence = '';
    return false;
  });
  return lines.join('\n').replace(/(`+)[^`\n]+?\1|\[[^\]\n]*\]\([^)\s]*\)|https?:\/\/\S+/gu, ' ');
};

/** The tasks an item names in its own words: its title, what it says and what it asks now. Not its tabs, which may speak of anything. */
const tasksNamed = (read: Readonly<Record<string, unknown>>, agenda: Readonly<Record<string, unknown>>) => {
  const page = isRecord(read.page) ? read.page : undefined;
  const round = Array.isArray(agenda.rounds) ? agenda.rounds.at(-1) : undefined;
  const words = textsIn([
    agenda.title,
    agenda.premise,
    agenda.whereWeAre,
    // With a page this holds the text of its tabs.
    page === undefined ? agenda.context : [page.overview, page.need, page.around, page.basis],
    page?.steps,
    page?.sections,
    ...(isRecord(round) ? [round.action, round.after] : []),
  ]);
  return new Set(
    words.flatMap(text =>
      findReferences(plainWords(text)).flatMap(({ reference }) => (reference.kind === 'task' ? [reference.id] : [])),
    ),
  );
};

/** THE TASKS AN ITEM IS ABOUT: the one its answer is the yes to, else those it links, else, with no link, those its words name. Each once. */
export const tasksOfItem = (read: unknown, asked: string | undefined): readonly string[] => {
  if (asked !== undefined) return [asked];
  if (!isRecord(read) || !isRecord(read.agenda)) return [];
  const linked = isRecord(read.agenda.links) ? read.agenda.links.tasks : undefined;
  const tasks: Iterable<unknown> = Array.isArray(linked) && linked.length > 0 ? linked : tasksNamed(read, read.agenda);
  return [...new Set(tasks)].filter((task): task is string => typeof task === 'string');
};

/**
 * THE ONE TASK AN ITEM IS ABOUT, whose documents stand in it. An item that links or names several shows none by itself, because nothing says which
 * one it asks about.
 */
export const taskOfItem = (read: unknown, asked: string | undefined): string | undefined => {
  const tasks = tasksOfItem(read, asked);
  return tasks.length === 1 ? tasks[0] : undefined;
};

/** The tabs of a task's documents, without the ones the item shows already: the same document never stands twice. A colon keeps the id its own. */
export const documentTabs = (
  task: string,
  documents: readonly TaskDocumentNamed[],
  shown: readonly ItemTab[],
): readonly Extract<ItemTab, { kind: 'work' }>[] =>
  documents
    .map(({ kind, name, task: of = task }) => ({
      kind: 'work' as const,
      id: `work:${of}:${kind}`,
      work: kind,
      task: of,
      name,
    }))
    .filter(each => !shown.some(tab => tab.kind === 'work' && tab.work === each.work && tab.task === each.task));
