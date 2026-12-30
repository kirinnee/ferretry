/**
 * WHAT LOOPS HAS TO SAY ABOUT WORK THAT STANDS STILL. It raises nothing for the owner: a ferret decides how its work goes on, so the words go the Board's
 * one road (`BoardApi.say`): its lead once, else the ferret above it, else the page of the task. Everything that is true now is named at every look; what
 * is named no more is over, but for a task that cannot be read now.
 */
import type { WorkWord } from '@ferretry/plugin-board/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';
import type { OwedResult } from '../rounds/ended-leads.ts';
import type { StuckRun } from '../rounds/step-failing.ts';

/** How long after a result came a ferret may still be started for it. What waits longer than that is not worth a start: whoever runs hears it. */
const STARTS_WITHIN_MS = 60 * 60_000;

/** The result of a round waits for a lead that has ended: it is started for it when it ended by itself, while the result is new. */
export const owedWord = ({ task, lead, name, seq, sinceMs }: OwedResult, nowMs: number): WorkWord => ({
  task: task as WorkWord['task'],
  key: `${task}:${lead}:${String(seq)}`,
  since: instantFromEpochMs(sinceMs),
  ferret: lead,
  what: 'its loop has a result that its lead has not read',
  line: `The loop of &${task} has a result you have not read. It comes to you now that you run: go on from there (${SHOWN_COMMANDS.roundShow(task)}).`,
  leadLine: `The loop of &${task} has a result, and ${name}, who leads it, does not run and has not read it. You are above ${name}, so you decide how the work goes on: read the result (${SHOWN_COMMANDS.roundShow(task)}), start ${name} again, or take the task over.`,
  toRead: `The result of the last round waits for ${name}, who does not run.\n\nTo go on, open ${name}'s page and press Resume: it then gets the result.`,
  ...(nowMs - sinceMs > STARTS_WITHIN_MS ? { startsNobody: true } : {}),
});

/** A loop that has not moved for a long time. No room on this computer is nothing a ferret can change, so that one goes to the task at once. */
export const stuckWord = (run: StuckRun): WorkWord => ({
  task: run.task as WorkWord['task'],
  key: `${run.task}:g${String(run.generation)}:${String(run.from)}`,
  since: instantFromEpochMs(run.from),
  ferret: run.lead,
  what: run.kind === 'busy' ? 'its loop waits for room on this computer' : 'its loop has not moved for a long time',
  line: `The loop of &${run.task} does not move. ${run.line} Look at it (${SHOWN_COMMANDS.roundShow(run.task)}) and decide how the work goes on.`,
  leadLine: `The loop of &${run.task} does not move. ${run.line} You are above the ferret that leads it, so you decide how the work goes on: look at it (${SHOWN_COMMANDS.roundShow(run.task)}).`,
  toRead: run.line,
  startsNobody: true,
  ...(run.kind === 'busy' ? { forNobody: true } : {}),
});
