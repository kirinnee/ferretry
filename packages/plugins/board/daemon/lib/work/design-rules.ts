/**
 * THE RULES OF A DESIGN (pure): which version is shown, whether one that is not settled holds the task, and whether the spec has to ask the owner.
 *
 * A design is never demanded. A task without one passes here as if this file were not there, however large it is.
 */
import {
  type CardStage,
  type DesignPage,
  formatTaskRef,
  type NonCardBlock,
  type Task,
} from '../../../contract/index.ts';
import type { DesignRow } from './design-ports.ts';
import { withoutQuick } from './stage-rules.ts';
import { isPhase, rank, standsAt } from './step-back.ts';

/** How the spec names the design's pages. No command stands beside it: a shell cuts one at the "&". */
export const namePages = (id: Task['id']): string => `Name in it the pages it stands on, like &${id}/<page>.`;

/** `design:<task id>:v<version>`: the entry of the owner's yes to one version (the raise key is `board.<entry>`). */
export const designEntry = (id: Task['id'], version: number): string => `design:${id}:v${String(version)}`;
export const parseDesignEntry = (entry: string): { readonly id: Task['id']; readonly version: number } | undefined => {
  const found = /^design:([A-Za-z0-9]+):v([1-9][0-9]*)(?::after-A[1-9][0-9]*)?$/u.exec(entry);
  return found?.[1] === undefined || found[2] === undefined
    ? undefined
    : { id: found[1] as Task['id'], version: Number(found[2]) };
};

export interface DesignStanding {
  readonly newest: number;
  /** The approved version that counts now. */
  readonly inForce: DesignRow | undefined;
  readonly waits: DesignRow | undefined;
  /**
   * The newest version whose yes was the owner's and that never got it, later than the one in force: it waits, or was taken back; or any the owner sent back
   * with "Change it". While there is one, no later version and no spec passes without the owner.
   */
  readonly unsettled: DesignRow | undefined;
}

/** `undefined`: the task has no design. `rows`: every version, the newest first. */
export const designStanding = (rows: readonly DesignRow[]): DesignStanding | undefined => {
  const newest = rows[0];
  if (newest === undefined) return undefined;
  const inForce = rows.find(row => row.state === 'approved');
  return {
    newest: newest.version,
    inForce,
    waits: rows.find(row => row.state === 'waits'),
    unsettled: rows.find(
      row =>
        row.version > (inForce?.version ?? 0) &&
        row.state !== 'draft' &&
        (row.approver === 'owner' || row.state === 'changes'),
    ),
  };
};

/** The reasons that make a yes the owner's. A design handed over before its lead could decide names others alone (whose idea it was, a new decision). */
const OWNERS: ReadonlySet<string> = new Set([
  'the-four',
  'money-or-live',
  'topic-said-ask',
  'joined-asks',
  'he-said-no',
  'design-unsettled',
]);
export const isOwners = (reasons: readonly { readonly code: string }[]): boolean =>
  reasons.some(({ code }) => OWNERS.has(code));

/** The version a reader sees who names none: the one that waits, else the one in force, else the newest. */
export const shownVersion = (standing: DesignStanding): number =>
  (standing.waits ?? standing.inForce)?.version ?? standing.newest;

/** A version that counted once, as the comparison with the spec needs it. */
export interface CountedDesign {
  readonly version: number;
  readonly since: string;
  readonly pages: readonly Pick<DesignPage, 'id' | 'sha'>[];
}

/**
 * What of the spec stands on an older design: the version that counted when the spec was written, and the pages the spec names (`&C12/rain`) that
 * changed or left since. `undefined`: nothing does. `counted`: the newest first, the one in force at its front.
 */
export const specOnOlder = (
  id: Task['id'],
  spec: { readonly markdown: string; readonly writtenAt: string },
  counted: readonly CountedDesign[],
): { readonly version: number; readonly pages: string[] } | undefined => {
  const now = counted[0];
  const then = counted.find(each => Date.parse(each.since) <= Date.parse(spec.writtenAt));
  if (now === undefined || then === undefined || then.version === now.version) return undefined;
  const shaIn = (design: CountedDesign, page: string) => design.pages.find(each => each.id === page)?.sha;
  const named = [...spec.markdown.matchAll(/&([A-Za-z]+[0-9]+)\/([a-z0-9-]{1,64})(?![a-z0-9-])/gu)]
    .filter(found => found[1] === id)
    .map(found => found[2] ?? '');
  const pages = [...new Set(named)].filter(page => {
    const before = shaIn(then, page);
    return before !== undefined && before !== shaIn(now, page);
  });
  return pages.length === 0 ? undefined : { version: then.version, pages };
};

/**
 * Why a move of the task to `to` has to wait for its design, or `undefined`. It holds only a move FORWARD, only while no version is in force, and
 * never the owner's own hand (the caller asks for ferrets alone). As far as Discovery, where a design is made, no move passes one.
 * `said`: the owner's own words let the task begin without a plan.
 */
export const designHolds = (
  task: Pick<Task, 'id' | 'work' | 'history' | 'dropped'>,
  to: CardStage,
  standing: DesignStanding | undefined,
  said: boolean,
): string | undefined => {
  const row = standing?.unsettled ?? standing?.waits;
  if (row === undefined || standing?.inForce !== undefined || !isPhase(to) || rank(to) <= rank(standsAt(task)))
    return undefined;
  if (rank(to) <= rank('discovery')) return undefined;
  const ref = formatTaskRef(task);
  if (standing?.unsettled === undefined)
    return said
      ? undefined
      : `version ${String(row.version)} of the design of ${ref} has no yes yet, and you decide who says it: say it yourself (fy task approve ${task.id} --design), or take the design back: fy task design ${task.id} --withdraw "why"`;
  const version = String(row.version);
  const takeBack = `fy task design ${task.id} --withdraw "why"`;
  if (row.state === 'waits' && task.dropped !== null)
    return `${ref} was dropped while version ${version} of its design waited for the owner’s yes, and that question went with it. Bring it back to its Discovery first, then they are asked again: fy task stage ${task.id} discovery --reason "why"`;
  if (row.state === 'waits')
    return `version ${version} of the design of ${ref} waits for the owner’s yes, so ${ref} does not go on to ${to}. Their yes moves it. If the design is not needed after all, take it back: ${takeBack}`;
  if (row.state === 'changes')
    return `the owner asked for changes to version ${version} of the design of ${ref}, so ${ref} does not go on to ${to}: hand over the next version (fy task design ${task.id} --from <folder>), or take it back: ${takeBack}`;
  // Taken back before a yes: the task may go on to its spec, and that one asks the owner. Nothing passes without a yes given after it.
  if (rank(to) <= rank('spec') || said) return undefined;
  const yes = task.work.spec?.approved;
  if (yes?.via === 'owner' && Date.parse(yes.at) >= Date.parse(row.at)) return undefined;
  return task.work.kind === 'find-out'
    ? `the design of ${ref} was taken back before the owner said yes to it, so ${ref} is not ${to} without them: hand over a design they can approve, or leave its end to them`
    : `the design of ${ref} was taken back before the owner said yes to it, so its spec needs the owner’s yes before it goes to ${to}`;
};

/** A task a design can be handed over for: its Discovery runs, or it is a find-out at work, or a design of it is in force already. */
export const designRefusal = (task: Task, standing: DesignStanding | undefined): string | undefined => {
  const { work } = task;
  const ref = formatTaskRef(task);
  if (task.dropped !== null || work.stage === 'superseded') return `${ref} is over: it takes no design`;
  if (work.triage === undefined)
    return `${ref} was not triaged yet: say its size and risk first (fy task triage ${task.id})`;
  if (standing?.inForce !== undefined)
    return work.stage === 'done' && work.kind !== 'find-out'
      ? `${ref} is done: make a new task for a new design`
      : undefined;
  if (work.stage === 'discovery' || (work.kind === 'find-out' && work.stage === 'work')) return undefined;
  const at = work.kind === 'find-out' ? 'work' : 'discovery';
  return `${ref} is at ${work.stage}, and a design is what its Discovery puts out: go there first (fy task stage ${task.id} ${at} --reason "…"), then hand it over`;
};

/** How the task's own story begins the line about a version handed over: it is there also when the designs cannot be read. */
export const HANDED_OVER = 'handed over design version ';
export const everHandedOver = (task: Pick<Task, 'history'>): boolean =>
  task.history.some(event => event.type === 'note' && event.text.startsWith(HANDED_OVER));

const FREED_BY = 'design-approval';
const isDesignBlock = (block: NonCardBlock): boolean => block.kind === 'decision' && block.freedBy === FREED_BY;

const waitsFor = (task: Task, version: number): string =>
  `the owner’s yes to design version ${String(version)} (${designEntry(task.id, version)})`;

/**
 * The task with no open block for its design: the yes came, or the owner asked for changes, or it was taken back. `version`: only the block of that
 * one, so an older answer that comes again leaves the version that waits now alone.
 */
export const freeDesignBlock = (task: Task, now: string, version?: number): Task => {
  const isOpen = (block: NonCardBlock): boolean =>
    isDesignBlock(block) &&
    block.freedAt === undefined &&
    (version === undefined || block.note === waitsFor(task, version));
  return (task.worldBlocks ?? []).some(isOpen)
    ? { ...task, worldBlocks: task.worldBlocks?.map(block => (isOpen(block) ? { ...block, freedAt: now } : block)) }
    : task;
};

/** The task with "the owner's yes to this version of the design is awaited" as its one open block about a design. */
export const withDesignBlock = (task: Task, version: number, now: string): Task => ({
  ...task,
  worldBlocks: [
    ...(task.worldBlocks ?? []).filter(block => !isDesignBlock(block)),
    {
      kind: 'decision',
      on: null,
      freedBy: FREED_BY,
      since: now,
      note: waitsFor(task, version),
    },
  ],
});

/** A task marked tiny is over with its ferret's one word: with a design handed over it is not tiny any more. */
export const notTiny = (task: Task): Task =>
  task.work.triage === undefined ? task : { ...task, work: { ...task.work, triage: withoutQuick(task.work.triage) } };
