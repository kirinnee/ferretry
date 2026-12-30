/**
 * HOW A WATCH WINDOW ENDED (E14): the pure half. Part D's `windowState` and `expectedChecks` say where the window stands and
 * whether it may prove; this file only reads them at the moment a watch ends and finds the words the lead is told. It decides
 * nothing about a task: the BOARD is told the facts and answers what they prove (`BoardApi.work.windowEnded`), and nothing
 * is moved: the lead reads it.
 */
import { type Instant } from '@ferretry/std';
import { expectedChecks, type WatchSpec, type WatchStats, windowState } from '../../../contract/index.ts';
import { wakeMessage } from './wake.ts';

/** The facts of an ended window. Everything the board reads, plus `wakes` (the lead's words only; the board never needs it). */
export interface EndFacts {
  readonly state: 'passed-quiet' | 'passed-with-wakes' | 'stopped';
  readonly canProve: boolean;
  readonly checks: number;
  readonly wakes: number;
  readonly expected: number;
}

/** What the board is told: the facts it reads, and not one more field (its schema is strict). */
export const toldToBoard = (facts: EndFacts): Pick<EndFacts, 'state' | 'canProve' | 'checks' | 'expected'> => ({
  state: facts.state,
  canProve: facts.canProve,
  checks: facts.checks,
  expected: facts.expected,
});

/**
 * The window as it stands at `at`, or `undefined` while it is still running. A watch ends its timer one tick before a window
 * that was never reached is over, so the caller passes the moment it is asking (the clock), and a window that has not passed
 * yet is never reported ended.
 */
export const endFacts = (spec: WatchSpec, at: Instant, stats: WatchStats, alone = false): EndFacts | undefined => {
  const report = windowState(spec, at, stats);
  if (report.state === 'running') return undefined;
  return {
    state: report.state,
    // A watch the ferret started for itself chose its own command ("true" is always quiet): it never proves a task. Only a watch a person said yes to does.
    canProve: report.canProve && !alone,
    checks: stats.checks,
    wakes: stats.wakes,
    expected: expectedChecks(spec, stats),
  };
};

const times = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`;

/**
 * The sentence the lead reads, with the board's own sentence after it (`told`), or a sentence saying the board could not be
 * told. Facts only: counts and the board's words, never probe text and never an instruction.
 */
export const endLine = (facts: EndFacts, told: string): string => {
  const covered = `${String(facts.checks)} of ${String(facts.expected)} expected checks`;
  switch (facts.state) {
    case 'passed-quiet':
      return `the window passed quiet (${covered}). ${told}`;
    case 'passed-with-wakes':
      return `the window passed after ${times(facts.wakes, 'wake')} (${covered}), so it proves nothing. ${told}`;
    case 'stopped':
      return `the watch was stopped after ${times(facts.checks, 'check')}. ${told}`;
  }
};

export const endMessage = (task: string, facts: EndFacts, told: string): string =>
  wakeMessage(task, endLine(facts, told));

export const endSendId = (task: string, generation: number): string => `watch-end:${task}:${String(generation)}`;
