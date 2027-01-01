/**
 * WHAT CHANGED (Work wiring E20b): the one rule that says how a topic or an agenda differs from the version it replaced.
 *
 * Both objects are written WHOLE, so "what changed" is never a log of edits: it is the current document compared with the
 * PREVIOUS STORED version of the same object (no per-device "last read", no read receipts). This file is the one place that
 * rule lives; the CLI prints its result as text and the app draws the same result as rendered prose, so the two can never disagree
 * about which parts differ.
 *
 * PURE: no clock, no I/O. A part is a labelled piece of text (a premise, one tab, one round); a part that did not change is not
 * listed. A part that exists only on one side is listed with the other side `undefined` (an added or a removed tab).
 * Fields and ordered lists (a link's words, a tab's type and place) are compared as structure before they are drawn.
 */
import { canonicalJson } from '@ferretry/std';
import { changedTabName, groupOf } from './topic-groups.ts';
import type { AgendaAction, AgendaBody, AgendaRound, TopicBody } from './topics.ts';

/** Which part of a document a change is of; `id` names the tab, or the round number, within it. */
export type ChangePart = 'title' | 'goal' | 'premise' | 'context' | 'tab' | 'where-we-are' | 'round' | 'links';

export interface Change {
  readonly part: ChangePart;
  /** Stable within a document: `title`, `premise`, `tab:<id>`, `round:<n>` …: what a list is keyed by. */
  readonly key: string;
  /** What the reader sees as the part's name. */
  readonly label: string;
  /** The text before; `undefined` when the part did not exist (it was added). */
  readonly before?: string;
  /** The text after; `undefined` when the part no longer exists (it was removed). */
  readonly after?: string;
}

/** One block of a text, and what the diff says of it. */
export interface DiffBlock {
  readonly kind: 'same' | 'removed' | 'added';
  readonly text: string;
}

/** Past this many block pairs the diff does not pair blocks up: the whole old text is removed and the whole new one added. */
export const MAX_DIFF_CELLS = 250_000;

/**
 * A text cut into blocks at its blank lines (a fenced code block holds its blank lines and is one block). The cut is the unit a
 * reader sees as a paragraph, a list or a table, so a diff of blocks reads like a diff of the rendered page.
 */
export const blocksOf = (text: string): readonly string[] => {
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: string | undefined;
  const flush = (): void => {
    if (current.length > 0) blocks.push(current.join('\n'));
    current = [];
  };
  for (const line of text.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence === undefined && marker !== undefined) fence = marker.slice(0, 1);
    else if (fence !== undefined && marker !== undefined && marker.startsWith(fence)) fence = undefined;
    if (fence === undefined && line.trim() === '') flush();
    else current.push(line);
  }
  flush();
  return blocks;
};

/** The blocks of `before` and `after` in reading order, each marked `same`, `removed` or `added` (a longest common subsequence). */
export const diffBlocks = (before: string, after: string): readonly DiffBlock[] => {
  const old = blocksOf(before);
  const next = blocksOf(after);
  if (old.length * next.length > MAX_DIFF_CELLS)
    return [
      ...old.map((text): DiffBlock => ({ kind: 'removed', text })),
      ...next.map((text): DiffBlock => ({ kind: 'added', text })),
    ];
  // lengths[i][j]: the longest common run of old[i..] and next[j..].
  const lengths: number[][] = Array.from({ length: old.length + 1 }, () => new Array<number>(next.length + 1).fill(0));
  for (let i = old.length - 1; i >= 0; i--)
    for (let j = next.length - 1; j >= 0; j--)
      (lengths[i] as number[])[j] =
        old[i] === next[j]
          ? ((lengths[i + 1] as number[])[j + 1] as number) + 1
          : Math.max((lengths[i + 1] as number[])[j] as number, (lengths[i] as number[])[j + 1] as number);
  const out: DiffBlock[] = [];
  let i = 0;
  let j = 0;
  while (i < old.length || j < next.length) {
    if (i < old.length && j < next.length && old[i] === next[j]) {
      out.push({ kind: 'same', text: old[i] as string });
      i++;
      j++;
    } else if (
      j >= next.length ||
      (i < old.length && ((lengths[i + 1] as number[])[j] as number) >= ((lengths[i] as number[])[j + 1] as number))
    ) {
      out.push({ kind: 'removed', text: old[i] as string });
      i++;
    } else {
      out.push({ kind: 'added', text: next[j] as string });
      j++;
    }
  }
  return out;
};

/** A change when the two texts differ (`undefined` on a side means that side has no such part). */
const textChange = (
  part: ChangePart,
  key: string,
  label: string,
  before: string | undefined,
  after: string | undefined,
): Change[] => (before === after ? [] : [{ part, key, label, ...opt('before', before), ...opt('after', after) }]);

const opt = <K extends string>(key: K, value: string | undefined): { readonly [P in K]?: string } =>
  (value === undefined ? {} : { [key]: value }) as { readonly [P in K]?: string };

// ─── topic ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What changed in a topic: its title, goal, premise, context and each tab (by its id, in the current order, then the removed ones). */
export const topicChanges = (before: TopicBody, after: TopicBody): readonly Change[] => {
  const was = placedTabs(before);
  const now = placedTabs(after);
  const tabs = [
    ...after.tabs.map(tab => tabChange(was.get(tab.id), now.get(tab.id), before.tabs, after.tabs)),
    ...before.tabs
      .filter(tab => !now.has(tab.id))
      .map(tab => tabChange(was.get(tab.id), undefined, before.tabs, after.tabs)),
  ].flat();
  return [
    ...textChange('title', 'title', 'Title', before.title, after.title),
    ...textChange('goal', 'goal', 'Goal', before.goal, after.goal),
    ...textChange('premise', 'premise', 'Premise', before.premise, after.premise),
    ...textChange('context', 'context', 'Context', before.context, after.context),
    ...tabs,
  ];
};

type Tab = TopicBody['tabs'][number];

/** A tab and its place among the tabs, counted from 1: the order is part of what a topic says. */
interface PlacedTab {
  readonly tab: Tab;
  readonly place: number;
}

const placedTabs = (topic: TopicBody): ReadonlyMap<string, PlacedTab> =>
  new Map(topic.tabs.map((tab, index) => [tab.id, { tab, place: index + 1 }] as const));

/**
 * One tab, its fields compared before anything is drawn. A new title and a new place are said in the label (the body may be the
 * same); a new type is a block of its own on each side, so both values are read. At least one side is given.
 */
const tabChange = (
  before: PlacedTab | undefined,
  after: PlacedTab | undefined,
  tabsBefore: readonly Tab[],
  tabsAfter: readonly Tab[],
): Change[] => {
  const shown = (after ?? (before as PlacedTab)).tab;
  const key = `tab:${shown.id}`;
  if (before === undefined || after === undefined)
    return [
      {
        part: 'tab',
        key,
        label: `Tab: ${changedTabName(after === undefined ? tabsBefore : tabsAfter, shown)}`,
        ...opt('before', before?.tab.body),
        ...opt('after', after?.tab.body),
      },
    ];
  const retitled = before.tab.title !== after.tab.title;
  const retyped = before.tab.type !== after.tab.type;
  const moved = before.place !== after.place;
  if (!retitled && !retyped && !moved && before.tab.body === after.tab.body) return [];
  // Named as the tab is drawn (a page below a group reads "Tab: Plan, Costs"); one that only moved into or out of a group says so.
  const was = changedTabName(tabsBefore, before.tab);
  const now = changedTabName(tabsAfter, after.tab);
  const homeBefore = groupOf(tabsBefore, before.tab.id)?.name;
  const homeAfter = groupOf(tabsAfter, after.tab.id)?.name;
  const homing =
    homeBefore === homeAfter
      ? ''
      : homeAfter === undefined
        ? ` (moved out of ${homeBefore})`
        : ` (moved into ${homeAfter})`;
  const name = `Tab: ${was === now ? now : `${was} → ${now}`}${homing}`;
  const words = (tab: Tab): string => (retyped ? `Type: ${JSON.stringify(tab.type)}\n\n${tab.body}` : tab.body);
  return [
    {
      part: 'tab',
      key,
      label: moved ? `${name} (moved from ${before.place} to ${after.place})` : name,
      before: words(before.tab),
      after: words(after.tab),
    },
  ];
};

// ─── agenda ───────────────────────────────────────────────────────────────────────────────────────────────────

type AgendaDoc = Omit<AgendaBody, 'rounds'> & { readonly rounds: readonly AgendaRound[] };

const fieldText = (field: Extract<AgendaAction, { type: 'form' }>['fields'][number]): string =>
  [
    `Field ${JSON.stringify(field.id)}: ${JSON.stringify(field.label)}`,
    `Type: ${field.type}; required: ${field.required === undefined ? 'not specified' : field.required ? 'yes' : 'no'}`,
    ...(field.name === undefined ? [] : [`Name: ${JSON.stringify(field.name)}`]),
    ...(field.options ?? []).map(
      option =>
        `Option: ${JSON.stringify(option.label)}${option.description === undefined ? '' : ` — ${JSON.stringify(option.description)}`}`,
    ),
    ...(field.recommended === undefined
      ? []
      : [`Recommended: ${field.recommended.map(value => JSON.stringify(value)).join(', ')}`]),
  ].join('\n\n');

/** An action in words, the way a round's text shows it. */
export const actionText = (action: AgendaAction): string => {
  switch (action.type) {
    case 'got-it':
      return 'Action: got it';
    case 'later':
      return 'Action: later';
    case 'choice':
      return [
        `Action: choose one of ${action.options.map(option => option.label).join(', ')}`,
        ...action.options.map(
          option =>
            `Option ${JSON.stringify(option.id)}: ${JSON.stringify(option.label)}${option.detail === undefined ? '' : ` — ${JSON.stringify(option.detail)}`}`,
        ),
        ...(action.recommended === undefined
          ? action.why === undefined
            ? []
            : [`Why: ${action.why}`]
          : [
              `Recommended: ${action.options.find(option => option.id === action.recommended)?.label ?? action.recommended}${action.why === undefined ? '' : `. ${action.why}`}`,
              `Recommended option: ${JSON.stringify(action.recommended)}`,
            ]),
      ].join('\n\n');
    case 'form':
      return [
        `Action: fill in ${action.fields.map(field => field.label).join(', ')}`,
        ...action.fields.map(fieldText),
      ].join('\n\n');
  }
};

/** One round as text: what happens after the reply, and what the owner is asked to do. */
export const roundText = (round: AgendaRound): string => `${round.after}\n\n${actionText(round.action)}`;

/** Compare the written structure before rendering. Replies are frozen owner records, not a rewrite's words. */
const roundChange = (index: number, before: AgendaRound | undefined, after: AgendaRound | undefined): Change[] => {
  if (before !== undefined && after !== undefined) {
    const old = canonicalJson({ after: before.after, action: before.action });
    const next = canonicalJson({ after: after.after, action: after.action });
    if (old.ok && next.ok && old.text === next.text) return [];
  }
  return [
    {
      part: 'round',
      key: `round:${index + 1}`,
      label: `Round ${index + 1}`,
      ...opt('before', before === undefined ? undefined : roundText(before)),
      ...opt('after', after === undefined ? undefined : roundText(after)),
    },
  ];
};

/**
 * The links as text: each field of each link is a block of its own under the link's place, its words quoted, so a title can never
 * read as part of a ref. `undefined`: there are no links.
 */
const linksText = (links: AgendaDoc['links']): string | undefined =>
  [
    ...(links.tasks.length === 0 ? [] : [`Tasks: ${links.tasks.join(', ')}`]),
    ...links.artifacts.flatMap((artifact, index) => [
      `Link ${index + 1} kind: ${artifact.kind}`,
      `Link ${index + 1} title: ${JSON.stringify(artifact.title)}`,
      `Link ${index + 1} ref: ${JSON.stringify(artifact.ref)}`,
    ]),
  ].join('\n\n') || undefined;

/** The written structure is compared first; the text is only how a difference is shown. */
const linksChange = (before: AgendaDoc['links'], after: AgendaDoc['links']): Change[] => {
  const old = canonicalJson(before);
  const next = canonicalJson(after);
  if (old.ok && next.ok && old.text === next.text) return [];
  return [
    {
      part: 'links',
      key: 'links',
      label: 'Links',
      ...opt('before', linksText(before)),
      ...opt('after', linksText(after)),
    },
  ];
};

/** What changed in an agenda: title, premise, context, where we are, each round (by its place in the thread) and its links. */
export const agendaChanges = (before: AgendaDoc, after: AgendaDoc): readonly Change[] => {
  const rounds = Math.max(before.rounds.length, after.rounds.length);
  return [
    ...textChange('title', 'title', 'Title', before.title, after.title),
    ...textChange('premise', 'premise', 'Premise', before.premise, after.premise),
    ...textChange('context', 'context', 'Context', before.context, after.context),
    ...textChange('where-we-are', 'where-we-are', 'Where we are', before.whereWeAre, after.whereWeAre),
    ...Array.from({ length: rounds }, (_, index) =>
      roundChange(index, before.rounds[index], after.rounds[index]),
    ).flat(),
    ...linksChange(before.links, after.links),
  ];
};

// ─── the plain text the CLI prints ───────────────────────────────────────────────────────────────────────────

/** `- ` before each line of a removed block, `+ ` before each line of an added one. */
const prefixed = (mark: string, text: string): string =>
  text
    .split('\n')
    .map(line => (line === '' ? mark.trimEnd() : `${mark}${line}`))
    .join('\n');

/**
 * The changes as plain text: a heading per part, then only the blocks that changed (`- ` removed, `+ ` added) and one line that
 * counts the blocks left out. Nothing changed (it cannot be, once a previous version exists, unless only the etag moved) says so.
 */
export const changesText = (changes: readonly Change[]): string => {
  if (changes.length === 0) return 'nothing changed';
  return changes
    .map(change => {
      const blocks = diffBlocks(change.before ?? '', change.after ?? '');
      const kept = blocks.filter(block => block.kind === 'same').length;
      const shown = blocks
        .filter(block => block.kind !== 'same')
        .map(block => prefixed(block.kind === 'added' ? '+ ' : '- ', block.text));
      const note = change.before === undefined ? ' (new)' : change.after === undefined ? ' (removed)' : '';
      return [
        `## ${change.label}${note}`,
        ...shown,
        ...(kept === 0 ? [] : [`  (${kept} unchanged ${kept === 1 ? 'block' : 'blocks'})`]),
      ].join('\n\n');
    })
    .join('\n\n');
};
