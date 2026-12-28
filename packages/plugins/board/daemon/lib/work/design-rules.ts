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
  const found = /^design:([A-Za-z0-9]+):v([1-9][0-9]*)$/u.exec(entry);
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
   * The newest version the owner was asked about and never said yes to, later than the one in force: it waits, was sent back with "Change it", or
   * was taken back. While there is one, no later version and no spec passes without the owner.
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
      row => row.version > (inForce?.version ?? 0) && row.state !== 'draft' && row.approver === 'owner',
    ),
  };
};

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
 * never the owner's own hand (the caller asks for ferrets alone). `said`: the owner's own words let the task begin without a plan.
 */
export const designHolds = (
  task: Pick<Task, 'id' | 'work' | 'history'>,
  to: CardStage,
  standing: DesignStanding | undefined,
  said: boolean,
): string | undefined => {
  const row = standing?.unsettled;
  if (row === undefined || standing?.inForce !== undefined || !isPhase(to) || rank(to) <= rank(standsAt(task)))
    return undefined;
  const ref = formatTaskRef(task);
  const version = String(row.version);
  const takeBack = `fy task design ${task.id} --withdraw "why"`;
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

/** What a stored picture is, read from its bytes: a name or a word of the sender's is never believed. */
export const pictureTypeOf = (bytes: Uint8Array): 'png' | 'jpeg' | 'webp' | 'gif' | 'svg' | undefined => {
  const starts = (...head: readonly number[]): boolean => head.every((byte, at) => bytes[at] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (starts(0xff, 0xd8, 0xff)) return 'jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'gif';
  if (starts(0x52, 0x49, 0x46, 0x46) && [0x57, 0x45, 0x42, 0x50].every((byte, at) => bytes[8 + at] === byte))
    return 'webp';
  const head = new TextDecoder().decode(bytes.subarray(0, 4096)).replace(/^\uFEFF/u, '');
  return /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*)*(?:<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/iu.test(head)
    ? 'svg'
    : undefined;
};
