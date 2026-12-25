/**
 * Every state in which a make task's rounds may WAIT or STAND, as ONE closed list. A step of the runner returns what it did, or the
 * reason it waits, or that the guard overtook it; a bare `return` does not compile, so a new wait cannot exist without a row here.
 * A row says who is told, in what words, what wakes it and within how many looks (a look = 15 s), and how it ends. The test walks the
 * record (rounds-waits.test.ts) and `docs`-style readers can print it; the words are the ones the code says.
 *
 * `where` names the place that owns the wait: the runner's own step, the start line, a stop, or a computer restart. Only the runner's
 * rows are RETURNED by the runner; the others are named here so one table holds them all and their proofs share keys.
 */
import { ROUND_TIMES } from '../../../contract/round-run.ts';

export interface WaitRow {
  readonly where: 'runner' | 'line' | 'stop' | 'boot';
  readonly told: 'lead' | 'owner' | 'writer' | 'caller' | 'line-words' | 'nobody';
  /** What the words of the telling look like. */
  readonly words: RegExp;
  readonly wakes: string;
  readonly withinLooks: number;
  /** How it ends when what wakes it never comes: a time and what it becomes, a person's act, or "open but told". */
  readonly end:
    | { readonly afterMs: number; readonly becomes: 'stop+item' | 'missed' | 'cancelled' | 'on' }
    | 'person'
    /** The day turns: it is told, and midnight ends it with nobody's help. */
    | 'midnight'
    | 'open-told';
  readonly proof: 'runner' | 'ferrets' | 'daemon';
  /** The only way to be silent without an end; the test pins the number of such rows. */
  readonly owed?: 'B8';
}

const MIN = 60_000;
const LOOK = 15_000;
/** A refusal that waiting never clears is missed after this much observed time (a harness being updated is "not installed" for a moment). */
export const CERTAIN_REFUSAL_MS = 2 * MIN;
const SPEND = /until (?:spend is known|that is settled)/iu;
const RESERVE = /set aside for/iu;
const CEILING = /limit of live loop ferrets/iu;

export const ROUND_WAITS = {
  // ── A. the runner waits ─────────────────────────────────────────────────────────────────────────────────────────────────
  // This run's own ferret, or Usage as a whole: refused before any role is looked at, about 75 s after every builder. A message each time
  // would be noise, so nobody is told until the five minutes are over, and then the stop and its item say it (`words` are the stop's).
  'spend-unknown': {
    where: 'runner',
    told: 'nobody',
    words: /^Stopped/u,
    wakes: 'the figure is read, or Usage answers again',
    withinLooks: 1,
    end: { afterMs: 5 * MIN, becomes: 'stop+item' },
    proof: 'runner',
  },
  // Another run's ferret: THAT run stops after five minutes and its ferret's last figure closes at most five minutes later. This run goes on.
  'other-unknown': {
    where: 'runner',
    told: 'lead',
    words: SPEND,
    wakes: 'the other run’s figure is read, or its ferret has left',
    withinLooks: 1,
    end: { afterMs: 10 * MIN, becomes: 'on' },
    proof: 'runner',
  },
  'left-unread': {
    where: 'runner',
    told: 'lead',
    words: /could not find out what .+ spent before/iu,
    wakes: 'the day turns, or the owner takes that ferret out',
    withinLooks: 1,
    end: 'midnight',
    proof: 'runner',
  },
  'task-unread': {
    where: 'runner',
    told: 'lead',
    words: /task could not be read/iu,
    wakes: 'the Board answers',
    withinLooks: 1,
    end: { afterMs: 5 * MIN, becomes: 'stop+item' },
    proof: 'runner',
  },
  'runs-of-day': {
    where: 'runner',
    told: 'lead',
    words: /runs for today/iu,
    wakes: 'the day turns',
    withinLooks: 1,
    end: 'midnight',
    proof: 'runner',
  },
  'others-reserve': {
    where: 'runner',
    told: 'lead',
    words: RESERVE,
    wakes: 'a ferret of another run ends and its last figure is read',
    withinLooks: 2,
    end: 'open-told',
    proof: 'runner',
  },
  'own-idle': {
    where: 'runner',
    told: 'lead',
    // One reserve still fits ("set aside for this task's ferrets"), or not even that ("too little"): its idle member may still change the figure.
    words: /set aside for this task|too little to start the next ferret/iu,
    wakes: 'the idle member of this run ends',
    withinLooks: 2,
    end: { afterMs: ROUND_TIMES.reviewMs, becomes: 'stop+item' },
    proof: 'runner',
  },
  'gate-shut': {
    where: 'runner',
    told: 'lead',
    words: /./u,
    wakes: 'the gate opens (a halt is lifted, the settings are fixed)',
    withinLooks: 1,
    end: 'person',
    proof: 'runner',
  },
  'machine-full': {
    where: 'runner',
    told: 'lead',
    words: CEILING,
    wakes: 'a role ends',
    withinLooks: 1,
    end: 'open-told',
    proof: 'runner',
  },
  'project-full': {
    where: 'runner',
    told: 'lead',
    words: CEILING,
    wakes: 'a role ends',
    withinLooks: 1,
    end: 'open-told',
    proof: 'runner',
  },
  // A refusal that may clear (a login or runner away, a pack limit, a timed-out money check): told once, tried on every look.
  'start-refused': {
    where: 'runner',
    told: 'lead',
    words: /could not start|waits:/iu,
    wakes: 'the same request id is accepted',
    withinLooks: 1,
    end: { afterMs: 45 * MIN, becomes: 'missed' },
    proof: 'runner',
  },
  // A refusal that waiting never clears (no such harness, a model that cannot be served, the folder, the state home).
  'start-refused-certain': {
    where: 'runner',
    told: 'lead',
    words: /could not start/iu,
    wakes: 'nothing: the same refusal comes again',
    withinLooks: 1,
    end: { afterMs: CERTAIN_REFUSAL_MS, becomes: 'missed' },
    proof: 'runner',
  },
  'launch-burnt': {
    where: 'runner',
    told: 'lead',
    words: /could not start/iu,
    wakes: 'nothing: the id was used by a launch that failed',
    withinLooks: 0,
    end: { afterMs: 3 * LOOK, becomes: 'missed' },
    proof: 'runner',
  },
  'head-unread-at-start': {
    where: 'runner',
    told: 'lead',
    words: /head/iu,
    wakes: 'the folder’s head can be read',
    withinLooks: 1,
    end: 'open-told',
    proof: 'runner',
  },
  // Silent for the first five minutes (the records are still loading after a start), then the run's own line says it (step-failing.ts); after 45 minutes the owner gets one item.
  // Nobody is TOLD by a message (there is nobody to tell yet): the run's own line and, after 45 minutes, the owner's item say it (step-failing.ts, stuck-run-items.ts).
  'lead-unknown': {
    where: 'runner',
    told: 'nobody',
    words: /./u,
    wakes: 'the roster is complete: the line and the item go',
    withinLooks: 1,
    end: { afterMs: 45 * MIN, becomes: 'on' },
    proof: 'runner',
  },
  'money-says-no': {
    where: 'runner',
    told: 'nobody',
    words: /./u,
    wakes:
      'nothing: the money has decided (a stop is made or saved, or the spec changed), and that stop is what is told',
    withinLooks: 1,
    end: { afterMs: 2 * LOOK, becomes: 'stop+item' },
    proof: 'runner',
  },
  // The watcher cannot save (money-blind.ts, proof money-blind.test.ts): a stop with an item, never a silence.
  'blind-save-failed': {
    where: 'stop',
    told: 'owner',
    words: /could not save what they spent/iu,
    wakes: 'the database answers again: the decided stop is written under the key of the item',
    withinLooks: 1,
    end: { afterMs: 0, becomes: 'stop+item' },
    proof: 'runner',
  },
  'blind-watch': {
    where: 'stop',
    told: 'owner',
    words: /could not save what they spent/iu,
    wakes: 'the database answers again: each such run gets the ordinary stop with its Go on',
    withinLooks: 1,
    end: { afterMs: 5 * MIN, becomes: 'stop+item' },
    proof: 'runner',
  },
  // The same table proves these two: they are not waits, the run is stopped or ended at once.
  'too-little-left': {
    where: 'stop',
    told: 'owner',
    words: /too little to start the next ferret|set aside/iu,
    wakes: 'the owner’s choice',
    withinLooks: 0,
    end: { afterMs: 0, becomes: 'stop+item' },
    proof: 'runner',
  },
  'lead-gone': {
    where: 'stop',
    told: 'owner',
    words: /ferret that led this task is gone/iu,
    wakes: 'the owner gives the task to another ferret',
    withinLooks: 1,
    end: { afterMs: 0, becomes: 'stop+item' },
    proof: 'runner',
  },
  'ended-quietly': {
    where: 'stop',
    told: 'lead',
    words: /Rounds ended/iu,
    wakes: 'the lead starts the rounds again',
    withinLooks: 1,
    end: 'open-told',
    proof: 'runner',
  },
  // ── E. old, proven already ──────────────────────────────────────────────────────────────────────────────────────────────
  'worker-runs': {
    where: 'runner',
    told: 'nobody',
    words: /./u,
    wakes: 'the worker ends',
    withinLooks: 1,
    end: { afterMs: ROUND_TIMES.buildMs, becomes: 'missed' },
    proof: 'runner',
  },
  'reviewers-run': {
    where: 'runner',
    told: 'nobody',
    words: /./u,
    wakes: 'the verdicts arrive',
    withinLooks: 1,
    end: { afterMs: ROUND_TIMES.reviewMs, becomes: 'missed' },
    proof: 'runner',
  },
  'verifier-runs': {
    where: 'runner',
    told: 'nobody',
    words: /./u,
    wakes: 'the verifiers end',
    withinLooks: 1,
    end: { afterMs: ROUND_TIMES.reviewMs, becomes: 'on' },
    proof: 'runner',
  },
  'quick-fix-runs': {
    where: 'runner',
    told: 'nobody',
    words: /./u,
    wakes: 'the quick fixer ends',
    withinLooks: 1,
    end: { afterMs: ROUND_TIMES.reviewMs, becomes: 'on' },
    proof: 'runner',
  },
  'design-runs': {
    where: 'runner',
    told: 'nobody',
    words: /./u,
    wakes: 'the design reviewer answers',
    withinLooks: 1,
    end: { afterMs: ROUND_TIMES.reviewMs, becomes: 'missed' },
    proof: 'runner',
  },
  'head-unread': {
    where: 'runner',
    told: 'lead',
    words: /head/iu,
    wakes: 'the head can be read',
    withinLooks: 1,
    end: 'open-told',
    proof: 'runner',
  },
  'head-moving': {
    where: 'runner',
    told: 'nobody',
    words: /./u,
    wakes: 'the next look reads the head again',
    withinLooks: 1,
    end: { afterMs: LOOK, becomes: 'on' },
    proof: 'runner',
  },
  'ci-unread': {
    where: 'runner',
    told: 'lead',
    words: /waiting/iu,
    wakes: 'the checks can be read',
    withinLooks: 1,
    end: 'open-told',
    proof: 'runner',
  },
  'checks-pending': {
    where: 'runner',
    told: 'lead',
    words: /waiting/iu,
    wakes: 'the check’s result',
    withinLooks: 1,
    end: 'open-told',
    proof: 'runner',
  },
  // ── B. the start line (proved with the real Loops door, beside this commit) ─────────────────────────────────────────────
  'line-unknown': {
    where: 'line',
    told: 'line-words',
    words: /waiting for the money check/iu,
    wakes: 'the figure is read',
    withinLooks: 1,
    end: { afterMs: 5 * MIN, becomes: 'cancelled' },
    proof: 'ferrets',
  },
  'line-reserve': {
    where: 'line',
    told: 'line-words',
    words: /waiting for the money check/iu,
    wakes: 'a reserve ends',
    withinLooks: 2,
    end: { afterMs: LOOK, becomes: 'cancelled' },
    proof: 'ferrets',
  },
  'board-unread': {
    where: 'line',
    told: 'line-words',
    words: /waiting for the money check/iu,
    wakes: 'the Board answers',
    withinLooks: 1,
    end: { afterMs: 5 * MIN, becomes: 'stop+item' },
    proof: 'ferrets',
  },
  'loops-off': {
    where: 'line',
    told: 'line-words',
    words: /waiting for the money check/iu,
    wakes: 'Loops is on again',
    withinLooks: 1,
    end: 'open-told',
    proof: 'ferrets',
  },
  'line-machine-again': {
    where: 'line',
    told: 'line-words',
    words: /waiting for memory/iu,
    wakes: 'the computer’s hold goes',
    withinLooks: 1,
    end: 'open-told',
    proof: 'ferrets',
  },
  // ── C. after a stop (Friday) ──────────────────────────────────────────────────────────────────────────────────────────────
  stopping: {
    where: 'stop',
    told: 'owner',
    words: /Stopping/iu,
    wakes: 'the stop answers',
    withinLooks: 1,
    end: 'open-told',
    proof: 'runner',
  },
  'money-stopped': {
    where: 'stop',
    told: 'owner',
    words: /./u,
    wakes: 'the owner’s yes',
    withinLooks: 0,
    end: 'person',
    proof: 'runner',
  },
  'day-stopped': {
    where: 'stop',
    told: 'owner',
    words: /./u,
    wakes: 'the owner’s yes (midnight alone changes nothing)',
    withinLooks: 0,
    end: 'person',
    proof: 'runner',
  },
  'left-stopped': {
    where: 'stop',
    told: 'owner',
    words: /./u,
    wakes: 'the next 9:00 AM of his zone',
    withinLooks: 0,
    end: 'person',
    proof: 'runner',
  },
  'half-done': {
    where: 'stop',
    told: 'lead',
    words: /Start the rounds again/iu,
    wakes: 'a new run within 10 s, or the lead is told',
    withinLooks: 1,
    end: { afterMs: 10_000, becomes: 'on' },
    proof: 'runner',
  },
  'spec-renewed': {
    where: 'stop',
    told: 'writer',
    words: /spec/iu,
    wakes: 'a yes to the new version',
    withinLooks: 1,
    end: 'person',
    proof: 'runner',
  },
  'spec-waits-yes': {
    where: 'stop',
    told: 'owner',
    words: /Go on/iu,
    wakes: 'his yes and Go on',
    withinLooks: 0,
    end: 'person',
    proof: 'runner',
  },
  'asks-off': {
    where: 'stop',
    told: 'lead',
    words: /./u,
    wakes: 'Asks is back: the item is raised within 1 look',
    withinLooks: 1,
    end: 'open-told',
    proof: 'runner',
  },
  // A step of the run that throws at every look: after five minutes of the same failure the run's reason carries one line, after 45 minutes the owner gets one item (step-failing.ts).
  'step-failing': {
    where: 'stop',
    told: 'owner',
    words: /Stuck since/iu,
    wakes: 'a step of the run works: the line and the item go',
    withinLooks: 1,
    end: { afterMs: 45 * MIN, becomes: 'on' },
    proof: 'runner',
  },
  'lead-ended': {
    where: 'stop',
    told: 'owner',
    words: /has ended/iu,
    wakes: 'the lead is started: the same send id goes out',
    withinLooks: 1,
    end: 'person',
    proof: 'runner',
  },
  // ── D. a computer restart (kaiya) ────────────────────────────────────────────────────────────────────────────────────────
  'boot-resume': {
    where: 'boot',
    told: 'nobody',
    words: /./u,
    wakes: 'the money door says yes, asked every 15 s',
    withinLooks: 1,
    end: { afterMs: 10 * MIN, becomes: 'missed' },
    proof: 'daemon',
  },
} as const satisfies Record<string, WaitRow>;

/** What the runner may answer: the rows it owns (`where: 'runner'`), each returned somewhere. A new one cannot be written without its row above. */
export type WaitReason = {
  [K in keyof typeof ROUND_WAITS]: (typeof ROUND_WAITS)[K]['where'] extends 'runner' ? K : never;
}[keyof typeof ROUND_WAITS];

/**
 * What one step of the runner did. `did`: an act was made (or the step had nothing to wait for). `waits`: the step cannot go on, and
 * says why. `overtaken`: a guard (`holds`, `intend`, `headIs`) said no: not a wait, the next look decides anew.
 */
export type StepOutcome = { readonly did: true } | { readonly waits: WaitReason } | { readonly overtaken: true };

export const DID: StepOutcome = { did: true };
export const OVERTAKEN: StepOutcome = { overtaken: true };
export const waits = (reason: WaitReason): StepOutcome => ({ waits: reason });
