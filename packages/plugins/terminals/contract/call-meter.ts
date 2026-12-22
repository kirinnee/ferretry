/** The call meter's port (docs/call-meter.md): CPU and memory of a ferret's shell commands as numbers that mean AT LEAST, and the words of a closed list for the programs inside them (`CALL_WORDS`): never a command line, a path or a process's own name. Optional on {@link TerminalsApi}. */
import { defineState } from '@ferretry/kernel/contract';

/**
 * `seen`: one command's own processes were looked at; the numbers are AT LEAST what they used (a look sees only what a
 * process has used so far). `shared`: no number, since it cannot be told which command was whose (see `why`). `none`:
 * no number, since nothing could be read or the command was too short.
 */
export type CallMeterHow = 'seen' | 'shared' | 'none';

/** Why there is no number: calls sent `together`, `other` work began beside it, still `running` after its call, or too `short`. Null: not measured at all. */
export type CallMeterWhy = 'together' | 'other' | 'running' | 'short';

/**
 * THE CLOSED LIST of program words (docs/call-meter.md). A process's name is read once, inside `parseStat`, compared with this
 * list and dropped: a name on no line is `other`, and a program can set any name, so a word says "a process that calls itself
 * this", never what it is. `short` is no program: it stands for short programs, and the last seconds of programs that ended.
 */
export const CALL_WORDS = [
  'other',
  'short',
  'nix',
  'direnv',
  'bash',
  'sh',
  'zsh',
  'fish',
  'dash',
  'bun',
  'node',
  'next',
  'deno',
  'npm',
  'pnpm',
  'yarn',
  'git',
  'rg',
  'fd',
  'gh',
  'docker',
  'cargo',
  'rustc',
  'tsc',
  'biome',
  'knip',
  'python',
  'go',
  'make',
  'task',
  'ssh',
  'aws',
  'curl',
  'jq',
  'sed',
  'awk',
  'grep',
  'find',
  'sleep',
  'cat',
  'tail',
  'xargs',
  'env',
  'timeout',
  'cc',
  'ld',
  'pre-commit',
  'claude',
  'codex',
  'fy',
  'fyd',
] as const;
export type CallWord = (typeof CALL_WORDS)[number];

/** A process that calls itself one of these may have done its work on another computer or in a service this machine's ferrets cannot see: the page says "built elsewhere, not measured" beside such a command. */
export const AWAY_WORDS: readonly CallWord[] = ['nix', 'docker', 'ssh', 'aws'];

/**
 * One stack of a command: the programs from its leader down (`direnv > bash > bun`; equal neighbours joined) and what they used.
 * The SUM over a command's stacks is AT LEAST-true (never above what the command used, and never above its `cpuMs`); the rest of
 * `cpuMs` is "not told apart", which includes what a process used while it ran another program (`nix` that became `bun`).
 * ONE stack alone is a good account, not a lower bound: a child younger than 100 ms takes its parent's word, and a process that
 * changed its word and changed back between two looks cannot be told. Its `short` stacks also hold the last stretch of children that ended.
 */
export interface CallTreeStack {
  readonly words: readonly CallWord[];
  /** About this much CPU (in ms) went to a process seen at this stack; all stacks together are at least-true (see above). */
  readonly cpuMs: number;
  /** AT LEAST this long (in ms) a process at this stack was seen alive across two looks, never more than the time from the first look to the last that saw it: it includes the time it waited for what it started. */
  readonly seenMs: number;
  /**
   * ABOUT this long (in ms) of that was time with NOTHING running under it: a process counts for a stretch between two looks only
   * when it had no child at either look and no ended child's CPU reached its `cutime` in between. A child that used under 10 ms
   * moves nothing there, so this is a good guess, not a lower bound. `seenMs` minus `selfMs` is about the time spent in what it started.
   */
  readonly selfMs: number;
  /** The resident memory of the largest single process seen at this stack, in bytes; null when none old enough was seen. */
  readonly peakBytes: number | null;
}

export interface CallMeterRow {
  /** Where the call's record sits in its transcript file. */
  readonly offset: number;
  /** Epoch ms the call began (the record's own time); `end` when it ended, null when no end was seen. */
  readonly start: number;
  readonly end: number | null;
  /** AT LEAST this much CPU, in ms; null when not measured. Zero is only ever a measured zero. */
  readonly cpuMs: number | null;
  /** AT LEAST this much: the resident memory of the largest single process of the command at one look, in bytes (never a sum: forked children share pages); null when not measured. */
  readonly peakBytes: number | null;
  /** How long from the command's start the looks saw it: the numbers hold for that stretch. Null when not measured. */
  readonly seenMs: number | null;
  readonly how: CallMeterHow;
  readonly why: CallMeterWhy | null;
  /** The stacks of the command, largest CPU first, at most 20; null when not measured. */
  readonly tree: readonly CallTreeStack[] | null;
  /** True when a program that may have worked elsewhere (`AWAY_WORDS`) was SEEN in the command: false means none was seen, not that none ran (one too short to be seen is not); null when not measured. */
  readonly away: boolean | null;
}

export interface CallMeterApi {
  /**
   * The rows of the calls in transcript file `file` of `ferret`, oldest offset first. `file` is the tail record's `source.identity` (the 16-character id the tail feed gives a transcript file), NOT the conversation reader's token for it. Total: it never throws. It does NOT
   * check who asks: the caller must apply the ferret-access rule (`mayTouch`) before it answers anyone.
   */
  rows(ferret: string, file: string): Promise<readonly CallMeterRow[]>;
}

/** The meter's own file: numbers and words of a closed list, a cache of the last 30 days and about 500 MB (a damaged one, or of another format, is dropped, never trusted). */
export const CallMeterStore = defineState({
  name: 'call-meter',
  path: 'call-meter.sqlite',
  store: 'sqlite-cache',
  format: 3,
});
