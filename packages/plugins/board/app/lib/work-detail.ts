/**
 * WHAT A WORK TASK'S DETAIL SAYS, as plain values: the triage record, the spec and its versions, the review rounds and the watch.
 * Every rule is CALLED, never copied: the bucket, the depth and the route are `clarityBucket`, `triageDepth` and `routeAfterTriage`
 * (the task model); a finding's class is the loops' `classifyWithReason`. This file reads facts the daemon already stored and
 * words them; it decides nothing, reads no clock (the caller passes `now`) and draws nothing.
 */

import {
  CLARITY_QUESTIONS,
  type ClarityQuestion,
  type TaskView,
  type TrackedAssumption,
  type TriageRecord,
  type WorkBlock,
  clarityBucket,
  routeAfterTriage,
  triageDepth,
} from '../../contract/index.ts';
import {
  type RoundRunRow,
  type RoundsAnswer,
  type WatchRow,
  classifyWithReason,
  type Finding,
} from '@ferretry/plugin-loops/contract';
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
  const facts: FactRow[] = [
    { label: 'Clarity', value: BUCKET_TEXT[clarityBucket(record.clarity)] },
    { label: 'Size', value: record.size },
    {
      label: 'Risk',
      value:
        record.risk.tags.length === 0 ? record.risk.level : `${record.risk.level} (${record.risk.tags.join(', ')})`,
    },
    { label: 'Spec depth', value: triageDepth(record) },
    { label: 'Goes to', value: ROUTE_TEXT[routeAfterTriage(record)] },
    { label: 'Find out', value: joined(record.discovery ?? [], 'nothing') },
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

export type SpecApprovalState = 'approved' | 'waiting-owner' | 'waiting-lead' | 'needs-no-yes' | 'unknown';

export interface SpecVersionLine {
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
  readonly state: SpecApprovalState;
  readonly stateText: string;
  /** Whether the owner's button is offered: the spec waits for the OWNER's yes. */
  readonly canApprove: boolean;
  /** The current version first, then older ones, newest first. */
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
        ? 'approved by the owner'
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

/** The spec of a task, worded; `null` for a task with none yet. */
export const specView = (task: Pick<TaskView, 'work' | 'history'>, now: number): SpecView | null => {
  const spec = task.work?.spec;
  if (spec === undefined) return null;
  const facts = versionFacts(task);
  const current = facts.get(spec.version) ?? {};
  const state: SpecApprovalState =
    spec.approved !== undefined
      ? spec.approved.via === 'none'
        ? 'needs-no-yes'
        : 'approved'
      : current.approver === 'owner'
        ? 'waiting-owner'
        : current.approver === 'lead'
          ? 'waiting-lead'
          : current.approver === 'none'
            ? 'needs-no-yes'
            : 'unknown';
  const stateText: Readonly<Record<SpecApprovalState, string>> = {
    approved: spec.approved === undefined ? 'approved' : `approved by the ${spec.approved.via}`,
    'waiting-owner': 'waiting for your yes',
    'waiting-lead': 'waiting for the lead’s yes',
    'needs-no-yes': 'needs no yes',
    unknown: 'no yes recorded yet',
  };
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
    stateText: stateText[state],
    canApprove: state === 'waiting-owner',
    versions: [head, ...older],
    boundCrossed: spec.boundCrossed === true,
  };
};

// ---------------------------------------------------------------------------------------------------
// Review rounds
// ---------------------------------------------------------------------------------------------------

const RUN_TEXT = {
  active: 'running',
  passed: 'passed: the judge said it is ready',
  tripped: 'stopped by the breaker: the lead has to choose',
  stopped: 'stopped',
} as const;

export interface FindingLine {
  readonly id: string;
  readonly issue: string;
  readonly text: string;
  readonly severity: string;
  readonly lens: string;
  readonly where: string | null;
  readonly why: string;
  readonly reviewer: string;
}

export interface RoundsView {
  /** The run's state in words, and why it is not moving when it says so. */
  readonly run: { readonly state: RoundRunRow['state']; readonly text: string; readonly reason: string | null } | null;
  readonly round: {
    readonly n: number;
    readonly state: string;
    readonly head: string | null;
    readonly missed: boolean;
    readonly total: number;
  } | null;
  readonly needs: readonly FindingLine[];
  readonly notes: readonly FindingLine[];
  readonly verify: readonly FindingLine[];
  readonly verdicts: readonly { readonly reviewer: string; readonly verdict: 'ready' | 'blocked' }[];
  /** How many needs a lead or the owner ruled "does not block" and locked. */
  readonly rulings: number;
  readonly empty: boolean;
}

const lineOf = (finding: Finding): FindingLine => ({
  id: finding.id,
  issue: finding.issue,
  text: finding.text,
  severity: finding.severity,
  lens: finding.lens,
  where:
    finding.file === undefined
      ? null
      : finding.line === undefined
        ? finding.file
        : `${finding.file}:${String(finding.line)}`,
  why: classifyWithReason(finding).reason,
  reviewer: finding.reviewer,
});

/** The rounds of a task: what the latest round found, sorted the way the loop sorts it, and where the run stands. */
export const roundsView = (answer: RoundsAnswer | null, run: RoundRunRow | null): RoundsView => {
  const round = answer?.round ?? null;
  const classed = (round?.findings ?? []).map(finding => ({ finding, class: classifyWithReason(finding).class }));
  const pick = (kind: 'need' | 'note' | 'verify'): readonly FindingLine[] =>
    classed.filter(entry => entry.class === kind).map(entry => lineOf(entry.finding));
  // Verdicts of the latest visit only: an older visit's counts for that visit alone.
  const visit = Math.max(-1, ...(round?.verdicts ?? []).map(verdict => verdict.visit));
  return {
    run:
      run === null
        ? null
        : {
            state: run.state,
            text: RUN_TEXT[run.state],
            reason: run.reason === null || run.reason === '' ? null : run.reason,
          },
    round:
      round === null
        ? null
        : {
            n: round.n,
            state: round.state,
            head: round.headSha === null ? null : round.headSha.slice(0, 7),
            missed: round.missed,
            total: answer?.rounds.length ?? 1,
          },
    needs: pick('need'),
    notes: pick('note'),
    verify: pick('verify'),
    verdicts: (round?.verdicts ?? [])
      .filter(verdict => verdict.visit === visit)
      .map(({ reviewer, verdict }) => ({ reviewer, verdict })),
    rulings: answer?.rulings.length ?? 0,
    empty: run === null && round === null,
  };
};

// ---------------------------------------------------------------------------------------------------
// The watch
// ---------------------------------------------------------------------------------------------------

const WINDOW_TEXT = {
  running: 'the window is running',
  'passed-quiet': 'the window ended quiet',
  'passed-with-wakes': 'the window ended, with wakes',
  stopped: 'stopped before the window ended',
} as const;

export interface WatchView {
  readonly facts: readonly FactRow[];
  /** The newest checks first. */
  readonly recent: readonly { readonly when: string; readonly outcome: 'quiet' | 'wake'; readonly reason: string }[];
  /** A probe waiting for the owner's yes never runs. */
  readonly pending: boolean;
}

/** The watch of a task, worded; `null` when it has none. */
export const watchView = (watch: WatchRow | null, now: number): WatchView | null => {
  if (watch === null) return null;
  const last = ageLabel(watch.stats.lastRunAt ?? null, now);
  return {
    pending: watch.approval === 'pending',
    facts: [
      {
        label: 'Watch',
        value: watch.approval === 'pending' ? 'waiting for the spec to be approved: no probe has run' : watch.state,
      },
      { label: 'Window', value: WINDOW_TEXT[watch.window.state] },
      { label: 'Proves', value: watch.window.canProve ? 'yes: enough checks ran' : 'not yet' },
      { label: 'Checks', value: `${String(watch.stats.checks)} (${String(watch.stats.wakes)} woke the lead)` },
      { label: 'Quiet run', value: `${String(watch.stats.quietRun)} in a row` },
      { label: 'Last check', value: last === null ? 'none yet' : `${last} ago` },
    ],
    recent: watch.recent.map(check => ({
      when: ageLabel(check.at, now) ?? '',
      outcome: check.outcome,
      reason: check.reason,
    })),
  };
};
