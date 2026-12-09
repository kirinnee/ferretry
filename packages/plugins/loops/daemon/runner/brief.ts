/**
 * WHAT A RUN IS TOLD (PLAN §5 step 5): the loop's own brief, then a generated header with the facts a run needs and the one way
 * to finish. Pure text. The header is built here, never from a stored string, so a stale brief cannot carry a stale budget.
 */
import { MAX_RUN_REPORT_BYTES } from '../../contract/index.ts';

export interface BriefFacts {
  readonly bin: string;
  readonly loopId: string;
  readonly title: string;
  readonly goal: string;
  readonly brief: string;
  readonly runId: string;
  readonly triggerKey: string;
  readonly round: number;
  readonly maxRounds: number;
  readonly minutes: number;
  readonly usd: number;
  /** The text the key's previous run reported, or none. */
  readonly lastReport: string | null;
  /** The loop's own stop rule words, e.g. `until card.shipped`. */
  readonly stopRule: string;
}

export const buildBrief = (facts: BriefFacts): string => {
  const lines = [
    `# Loop run ${facts.runId} — ${facts.title}`,
    '',
    `Goal of the loop ${facts.loopId}: ${facts.goal}`,
    `Trigger: ${facts.triggerKey}, round ${String(facts.round)} of at most ${String(facts.maxRounds)}.`,
    `Budget: ${String(facts.minutes)} minutes and $${String(facts.usd)} for this run; it is stopped at the deadline.`,
    `Stop rule: ${facts.stopRule}.`,
    facts.lastReport === null
      ? 'The last run on this trigger left no report.'
      : `The last run on this trigger reported:\n${facts.lastReport}`,
    '',
    `Finish with \`${facts.bin} loop report --outcome changed|nothing|blocked|needs-owner|done "<at most ${String(MAX_RUN_REPORT_BYTES / 1024)} KiB>"\`.`,
    'Only this run may report, once, while it runs.',
    '',
    '---',
    '',
    facts.brief,
  ];
  return lines.join('\n');
};
