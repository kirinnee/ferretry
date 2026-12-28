/**
 * A YES THAT LASTS (point 129): "Allow for longer" on a question about a tool with a login. A yes holds for the tool, the install, the
 * project, the KIND of act and the TARGET (cluster and namespace, account and region, server), and for one ferret or for the project's
 * ferrets. It ends after a number of times or at a time, whichever the person chose, and a project's yes ends when the project is
 * taken off. Pure: the daemon keeps the list in a file and calls these under one lock.
 *
 * Keys, deletes and an unknown word are NEVER here: their yes is for once only (a "next 3" would be a yes to something nobody saw).
 */
import { z } from 'zod';
import type { ActKind } from './kinds.ts';

/** The kinds a yes may last for. The rest are once only. */
export const LONGER_KINDS: readonly ActKind[] = ['look', 'change'];
export const canBeLonger = (kind: ActKind): boolean => LONGER_KINDS.includes(kind);

/** The most times a yes may count, and the longest it may last: a yes with no end is no yes. */
export const MAX_TIMES = 100;
export const MAX_LONGER_MS = 7 * 24 * 3_600_000;
export const MAX_GRANTS = 200;

/** How long a yes lasts: a number of times, or until a moment. */
export type Longer = { readonly times: number } | { readonly until: number };

export const GrantSchema = z.strictObject({
  id: z.string().min(1).max(64),
  project: z.string().min(1).max(64),
  tool: z.string().min(1).max(64),
  install: z.string().min(1).max(64),
  kind: z.enum(['look', 'change']),
  /** What the yes was given for, as Ferretry read it when it asked ("garden-prod/garden"); a command whose target reads otherwise does not match. */
  target: z.string().min(1).max(512),
  /** The install's login as it stood when the yes was given (a fingerprint, never a value): another login is another install for a yes. */
  login: z.string().min(1).max(128).optional(),
  /** `project`, or the one ferret's id. */
  scope: z.string().min(1).max(64),
  /** Times left; absent when the yes counts by time. */
  left: z.number().int().min(0).max(MAX_TIMES).optional(),
  /** Absolute clock milliseconds the yes ends at; absent when it counts by times. */
  until: z.number().int().positive().optional(),
  at: z.number().int().positive(),
});
export type Grant = z.infer<typeof GrantSchema>;

export const GrantsFileSchema = z.strictObject({ grants: z.array(GrantSchema).max(MAX_GRANTS) });
export type GrantsFile = z.infer<typeof GrantsFileSchema>;

/** One command as the check settled it: who asks, for which install of which project, what it does and where. */
export interface ToolCall {
  readonly project: string;
  readonly tool: string;
  readonly install: string;
  readonly kind: ActKind;
  readonly target: string;
  readonly ferret: string;
  /** The fingerprint of the install's login now; a yes given under another does not cover it. */
  readonly login?: string;
}

/** Whether a longer yes is within the limits (a count or a time worth having, and no more than the most). */
export function longerWithin(longer: Longer, now: number): boolean {
  if ('times' in longer) return Number.isInteger(longer.times) && longer.times >= 1 && longer.times <= MAX_TIMES;
  return Number.isInteger(longer.until) && longer.until > now && longer.until - now <= MAX_LONGER_MS;
}

/** The grant a yes makes, or `undefined` when the kind may not last or the choice is out of limits. */
export function grantOf(
  id: string,
  call: ToolCall,
  scope: 'ferret' | 'project',
  longer: Longer,
  now: number,
): Grant | undefined {
  if (!canBeLonger(call.kind) || !longerWithin(longer, now)) return undefined;
  return {
    id,
    project: call.project,
    tool: call.tool,
    install: call.install,
    kind: call.kind as 'look' | 'change',
    target: call.target,
    ...(call.login === undefined ? {} : { login: call.login }),
    scope: scope === 'project' ? 'project' : call.ferret,
    ...('times' in longer ? { left: longer.times } : { until: longer.until }),
    at: now,
  };
}

/** Whether a grant has ended: out of times, or past its time. */
export const ended = (grant: Grant, now: number): boolean =>
  (grant.left !== undefined && grant.left <= 0) || (grant.until !== undefined && grant.until <= now);

/** Whether a grant covers a call: the same tool, install, project, kind and target, for this ferret or the whole project, and not ended. */
export function covers(grant: Grant, call: ToolCall, now: number): boolean {
  return (
    !ended(grant, now) &&
    grant.project === call.project &&
    grant.tool === call.tool &&
    grant.install === call.install &&
    grant.kind === call.kind &&
    grant.target === call.target &&
    grant.login === call.login &&
    (grant.scope === 'project' || grant.scope === call.ferret)
  );
}

/** What is left of a list once the ended ones are dropped. */
export const live = (grants: readonly Grant[], now: number): readonly Grant[] => grants.filter(g => !ended(g, now));

/**
 * Takes one use for a call, at the START of the command: the first grant that covers it, with a count counted down by one. The caller holds
 * the one lock around read, take and write, so two runs at once cannot both take the last one. `taken` is absent when nothing covers it.
 */
export function take(
  grants: readonly Grant[],
  call: ToolCall,
  now: number,
): { readonly grants: readonly Grant[]; readonly taken?: Grant } {
  const kept = live(grants, now);
  const at = kept.findIndex(g => covers(g, call, now));
  if (at === -1) return { grants: kept };
  const grant = kept[at] as Grant;
  const next: Grant = grant.left === undefined ? grant : { ...grant, left: grant.left - 1 };
  const rest = kept.map((g, i) => (i === at ? next : g));
  return { grants: live(rest, now), taken: grant };
}

/** A grant taken back, whoever's it was. */
export const withdraw = (grants: readonly Grant[], id: string): readonly Grant[] => grants.filter(g => g.id !== id);

/** The grants a project's removal ends. */
export const withoutProject = (grants: readonly Grant[], project: string): readonly Grant[] =>
  grants.filter(g => g.project !== project);

/**
 * The grants whose install is still the one they were given for. `stands` says whether an install (project, tool, install name) is still
 * there with the same login: a yes does not pass to a new install of the same name, nor to the same install given another login.
 */
export const standing = (grants: readonly Grant[], stands: (grant: Grant) => boolean): readonly Grant[] =>
  grants.filter(stands);

/** A grant said in words for the page ("2 of 3 left", "until 4:30 PM"): the clock is the caller's, so the time is handed in as text. */
export function leftWords(grant: Grant, untilText: (ms: number) => string): string {
  const parts = [
    ...(grant.left === undefined ? [] : [`${grant.left} left`]),
    ...(grant.until === undefined ? [] : [`until ${untilText(grant.until)}`]),
  ];
  return parts.join(' · ');
}
