/**
 * WHAT A WORK TASK'S DETAIL SAYS, as plain values: the triage record and the spec with its versions and where its yes stands. The
 * rules are CALLED, never copied: the bucket, the depth and the route are `clarityBucket`, `triageDepth` and `routeAfterTriage` (the
 * task model), and where the yes stands is the DAEMON's answer (`GET .../spec`, the facts the approve route reads), never a guess from
 * history. The review rounds and the watch are LOOPS' to draw (a `card.detail` panel): the board reads nothing of loops. This file reads
 * no clock (the caller passes `now`) and draws nothing.
 */

import {
  CLARITY_QUESTIONS,
  type ClarityQuestion,
  type TaskView,
  type WorkSpecState,
  type TrackedAssumption,
  type TriageRecord,
  type WorkBlock,
  clarityBucket,
  routeAfterTriage,
  triageDepth,
} from '../../contract/index.ts';
import { ageLabel } from './board-present.ts';

/** One labelled fact: a word on the left, its value on the right. */
export interface FactRow {
  readonly label: string;
  readonly value: string;
}

// ---------------------------------------------------------------------------------------------------
// Triage
// ---------------------------------------------------------------------------------------------------

const ROUTE_TEXT = {
  spec: 'straight to the spec',
  discovery: 'discovery first',
  'scoping-with-owner': 'scoped with the owner first',
  'mitigate-first': 'stop the harm first',
} as const;

const BUCKET_TEXT = { clear: 'clear', partly: 'partly clear', vague: 'vague' } as const;

export interface TriageView {
  /** Bucket, size, risk, depth, route and the rest, in the order a person reads them. */
  readonly facts: readonly FactRow[];
  /** The six fixed questions and how each was answered. */
  readonly questions: readonly { readonly text: string; readonly yes: boolean }[];
  /** The full tracked list (triage's plus discovery's) when discovery kept one, else triage's own as open. */
  readonly assumptions: readonly TrackedAssumption[];
}

const joined = (parts: readonly string[], none: string): string => (parts.length === 0 ? none : parts.join(', '));

/** The triage record of a task, worded; `null` for a task triage has not seen. */
export const triageView = (work: WorkBlock | undefined): TriageView | null => {
  const record: TriageRecord | undefined = work?.triage;
  if (work === undefined || record === undefined) return null;
  // A part was triaged with the task above it: the six answers are the Board's own minimum, nobody gave them.
  if (record.quick === true && work.origin?.kind === 'part')
    return {
      facts: [
        { label: 'Triaged', value: 'with the task it is a part of: no plan, and a merged pull request builds it' },
      ],
      questions: [],
      assumptions: [],
    };
  const facts: FactRow[] = [
    { label: 'Clarity', value: BUCKET_TEXT[clarityBucket(record.clarity)] },
    { label: 'Size', value: record.size },
    {
      label: 'Risk',
      value:
        record.risk.tags.length === 0 ? record.risk.level : `${record.risk.level} (${record.risk.tags.join(', ')})`,
    },
    // `quick`: what its triage called tiny, and a Discovery, have no plan to write.
    ...(record.quick === true
      ? [{ label: 'Goes to', value: 'straight to work, with no plan' }]
      : [
          { label: 'Spec depth', value: triageDepth(record) },
          { label: 'Goes to', value: ROUTE_TEXT[routeAfterTriage(record)] },
        ]),
    { label: 'Discovery', value: joined(record.discovery ?? [], 'nothing') },
  ];
  if (record.emergency) facts.push({ label: 'Emergency', value: 'yes: stop the harm first' });
  if (record.performance !== undefined) {
    facts.push({
      label: 'Performance',
      value: `${record.performance.mode === 'felt' ? 'felt' : 'measured'}: ${record.performance.params.join(' > ')}`,
    });
  }
  const questions = (Object.keys(CLARITY_QUESTIONS) as ClarityQuestion[]).map(key => ({
    text: CLARITY_QUESTIONS[key],
    yes: record.clarity.answers[key],
  }));
  const assumptions: readonly TrackedAssumption[] =
    work.discovery?.assumptions ?? record.assumptions.map(assumption => ({ ...assumption, status: 'open' as const }));
  return { facts, questions, assumptions };
};

// ---------------------------------------------------------------------------------------------------
// The spec and its versions
// ---------------------------------------------------------------------------------------------------

type SpecApprovalState = 'approved' | 'waiting-owner' | 'waiting-lead' | 'needs-no-yes' | 'none' | 'unread';

interface SpecVersionLine {
  readonly version: number;
  readonly current: boolean;
  /** Who said yes, in words; `null` while it has not one. */
  readonly approval: string | null;
  /** What happened to it: written when, and the change of mind that replaced it. */
  readonly notes: readonly string[];
}

export interface SpecView {
  readonly version: number;
  readonly bytes: number;
  /** The text of the current version; `null` when this read did not carry it. */
  readonly markdown: string | null;
  /** Where approval stands, AS THE DAEMON SAYS IT NOW, never worked out from the history; `unread` until it answered for this version. */
  readonly state: SpecApprovalState;
  readonly stateText: string;
  readonly reasons: WorkSpecState['reasons'];
  /** Whether the owner's button is offered: the daemon says this caller's yes would be taken for THIS version. */
  readonly canApprove: boolean;
  /** The current version first, then older ones, newest first (from the history window: a record, not a gate). */
  readonly versions: readonly SpecVersionLine[];
  /** True when the current spec moved a bound the approved one had. */
  readonly boundCrossed: boolean;
}

interface VersionFacts {
  writtenAt?: string;
  approver?: 'owner' | 'lead' | 'none';
  approvedAt?: string;
  approvedBy?: string;
  approvedVia?: 'owner' | 'lead' | 'none';
  supersededBy?: number;
  words?: string;
}

/** The version facts the task's history window holds, by version. */
const versionFacts = (task: Pick<TaskView, 'history'>): ReadonlyMap<number, VersionFacts> => {
  const byVersion = new Map<number, VersionFacts>();
  const of = (version: number): VersionFacts => {
    const known = byVersion.get(version);
    if (known !== undefined) return known;
    const fresh: VersionFacts = {};
    byVersion.set(version, fresh);
    return fresh;
  };
  for (const event of task.history) {
    if (event.type === 'spec-written') {
      const facts = of(event.version);
      facts.writtenAt = event.at;
      facts.approver = event.approver;
    } else if (event.type === 'spec-approved') {
      const facts = of(event.version);
      facts.approvedAt = event.at;
      facts.approvedVia = event.via;
      if (event.by !== undefined) facts.approvedBy = event.by;
    } else if (event.type === 'superseded') {
      const facts = of(event.fromVersion);
      facts.supersededBy = event.toVersion;
      facts.words = event.words;
    }
  }
  return byVersion;
};

const approvalWords = (facts: VersionFacts, now: number): string | null => {
  if (facts.approvedVia === undefined) return null;
  const when = ageLabel(facts.approvedAt ?? null, now);
  const who =
    facts.approvedVia === 'none'
      ? 'needed no yes'
      : facts.approvedVia === 'owner'
        ? 'approved by you'
        : 'approved by the lead';
  return when === null ? who : `${who}, ${when} ago`;
};

const versionNotes = (facts: VersionFacts, now: number): readonly string[] => {
  const notes: string[] = [];
  const written = ageLabel(facts.writtenAt ?? null, now);
  if (written !== null) notes.push(`written ${written} ago`);
  if (facts.supersededBy !== undefined) {
    notes.push(
      `replaced by version ${String(facts.supersededBy)}${facts.words === undefined ? '' : `: ${facts.words}`}`,
    );
  }
  return notes;
};

/** What each daemon answer says in words. `none` names the stage, because "no yes is awaited" has a reason a person can read. */
const stateWords = (state: WorkSpecState | null, spec: NonNullable<WorkBlock['spec']>, stage: string): string => {
  if (state === null) return 'where the yes stands has not been read yet';
  switch (state.state) {
    case 'approved':
      return state.approver === 'none' || state.approver === null
        ? 'needs no yes'
        : state.approver === 'owner'
          ? 'approved by you'
          : `approved by the ${state.approver}`;
    case 'waiting-owner':
      return 'waiting for your yes';
    case 'waiting-lead':
      return 'waiting for a yes: its ferret decides, and you can say it too';
    case 'none':
      return spec.approved === undefined ? `no yes is awaited (the task is at ${stage})` : 'approved';
  }
};

/** The spec of a task, worded; `null` for a task with none yet. `approval` is the daemon's current answer (`null` until read). */
export const specView = (
  task: Pick<TaskView, 'work' | 'history'>,
  approval: WorkSpecState | null,
  now: number,
): SpecView | null => {
  const spec = task.work?.spec;
  if (spec === undefined) return null;
  const facts = versionFacts(task);
  const current = facts.get(spec.version) ?? {};
  // The daemon's answer counts only for the version on screen: an answer about another version is one read before a change.
  const live = approval !== null && approval.version === spec.version ? approval : null;
  const state: SpecApprovalState =
    live === null ? 'unread' : live.state === 'approved' && live.approver === 'none' ? 'needs-no-yes' : live.state;
  const older = [...facts.keys()]
    .filter(version => version !== spec.version)
    .sort((a, b) => b - a)
    .map(
      (version): SpecVersionLine => ({
        version,
        current: false,
        approval: approvalWords(facts.get(version) ?? {}, now),
        notes: versionNotes(facts.get(version) ?? {}, now),
      }),
    );
  const head: SpecVersionLine = {
    version: spec.version,
    current: true,
    approval:
      spec.approved === undefined
        ? null
        : approvalWords({ ...current, approvedVia: spec.approved.via, approvedAt: spec.approved.at }, now),
    notes: versionNotes(current, now),
  };
  return {
    version: spec.version,
    bytes: spec.bytes,
    markdown: spec.markdown ?? null,
    state,
    stateText:
      live === null && approval !== null
        ? 'where the yes stands changed: reading it again'
        : stateWords(live, spec, task.work?.stage ?? 'spec'),
    reasons: live?.reasons ?? [],
    canApprove: live !== null && live.canApprove,
    versions: [head, ...older],
    boundCrossed: spec.boundCrossed === true,
  };
};
