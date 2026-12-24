import type { RoundRunRow, VerdictAt, WatchRow, Finding } from '../../contract/index.ts';
import type { RoundRecord, RoleRecord } from '../../daemon/lib/round-store.ts';
import { needsLedger, type JudgementInput } from '../../daemon/lib/rounds/assess.ts';
import type { PendingEntry } from '../../daemon/lib/rounds/ledger.ts';
import type { DetailFacts } from '../../daemon/lib/rounds/detail.ts';
import { CONFIG, NEED } from './rounds-rig.ts';
import { HEAD_A, SPEC, digestOf } from './rounds-facts.ts';
import { emptyStats, readMakeSpec } from '../../contract/index.ts';
import { spec, T0 } from './watch-rig.ts';
import { instantFromEpochMs } from '@ferretry/std';

export const RUN: RoundRunRow = {
  task: 'F12',
  project: 'unfiled',
  lead: 'fy-lead',
  state: 'active',
  reason: null,
  config: CONFIG,
  startedAt: 1,
  endedAt: null,
  generation: 1,
};
export const CHECKPOINT = {
  head: HEAD_A,
  at: 1,
  visit: 3,
  openIssues: [],
  commands: [
    { name: 'local:bun test packages/x', sha: HEAD_A, exitCode: 0, timedOut: false, status: 'pass', tail: 'ok' },
  ],
};
export const ROUND: RoundRecord = {
  task: 'F12',
  n: 2,
  headSha: HEAD_A,
  state: 'reviewing',
  startedAt: 1,
  endedAt: null,
  missed: false,
  rev: 0,
  generation: 1,
  specDigest: digestOf(SPEC),
  visit: 3,
  checkpoint: CHECKPOINT,
};
export const ROLE: RoleRecord = {
  task: 'F12',
  round: 2,
  ferret: 'fy-review',
  role: 'reviewer',
  lead: 'fy-lead',
  startedAt: 1,
  slot: 'reviewer-0',
  visit: 3,
};
export const VERDICT: VerdictAt = { reviewer: ROLE.ferret, sha: HEAD_A, verdict: 'ready', visit: 3 };
export const finding = (over: Partial<Finding> = {}): Finding => ({
  ...NEED,
  lens: 'rules',
  severity: 'high',
  evidence: [{ kind: 'test', detail: 'blank.test.ts fails' }],
  id: 'fnd-1',
  issue: 'iss-1',
  reviewer: 'fy-review',
  ...over,
});
export const ledger = (findings: readonly Finding[] = []) => ({
  ...needsLedger({
    rounds: [{ n: 2, missed: false, findings }],
    rulings: [],
    closed: new Set(),
    rankedParams: undefined,
  }),
  missed: 0,
  rulings: 0,
});
export const judgement = (over: Partial<JudgementInput> = {}): JudgementInput => {
  const spec = readMakeSpec(SPEC);
  if (!spec.ok) throw new Error('fixture spec failed');
  return {
    head: HEAD_A,
    spec: spec.value,
    ledger: ledger(),
    checks: {
      kind: 'ready',
      required: ['ci:lint'],
      checks: [
        { name: 'ci:lint', sha: HEAD_A, status: 'pass' },
        { name: 'local:bun test packages/x', sha: HEAD_A, status: 'pass' },
      ],
      notes: [],
    },
    missedRounds: 0,
    expectedReviewers: ['fy-review'],
    verdicts: [VERDICT],
    deadlineMs: undefined,
    nowMs: 10,
    ...over,
  };
};
export const detailFacts = (over: Partial<DetailFacts> = {}): DetailFacts => ({
  task: 'F12',
  run: RUN,
  round: ROUND,
  total: 2,
  ledger: ledger(),
  verdicts: [VERDICT],
  judgement: 'waiting for the runner to record its judgement',
  head: HEAD_A,
  queue: { toStart: [], pending: [] },
  decision: undefined,
  watch: null,
  askId: null,
  ...over,
});
export const WATCH: WatchRow = {
  task: 'F12' as WatchRow['task'],
  state: 'active',
  approval: 'pending',
  digest: 'a'.repeat(64),
  lead: 'fy-lead',
  creator: 'fy-lead',
  spec: spec(),
  stats: emptyStats(instantFromEpochMs(T0)),
  brokenReported: false,
  wakeLimit: 24,
  wakesInDay: 0,
  sentence: 'Checks every 5 minutes until 30 Dec. Wakes aniya at most 24 times a day; cost per wake: not known.',
  notes: [],
  window: { state: 'running', canProve: false },
  recent: [],
};

/** A delivered trip remains the authority for both its question and identity. */
export const TRIP: PendingEntry = {
  seq: 1,
  task: 'F12',
  generation: 1,
  round: 2,
  visit: 3,
  kind: 'trip',
  terminal: true,
  recipient: 'fy-lead',
  message: {
    type: 'trip',
    stage: 'failed',
    text: 'The deadline has passed.',
    reasons: ['deadline-passed'],
    choices: ['more-rounds', 'split', 'change-spec', 'drop'],
  },
  built: null,
  noted: true,
  sent: true,
  tries: 0,
  createdAt: 10,
  lead: 'fy-lead',
  runState: 'tripped',
  runGeneration: 1,
};

/** The same trip for a task the breaker STALLED: held for the owner until they free it. */
export const STALLED_TRIP: PendingEntry = {
  ...TRIP,
  built: JSON.stringify({ moved: true }),
  message: {
    type: 'trip',
    stage: 'stalled',
    text: 'The same needs stayed open.',
    reasons: ['same-needs-open'],
    choices: ['more-rounds', 'split', 'change-spec', 'drop'],
  },
};
