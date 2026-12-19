import { renderRelearnLevels } from './levels.ts';
/** Turns the cells' results into the gate's tables (Markdown). Pure. */
import type { LatencyCell, TvFirst, TvRun } from './cells.ts';
import { pairedDifferences } from './cells.ts';
import {
  type CallScore,
  type TurnDetail,
  addTallies,
  latencySummary,
  wronglyAccepted,
  wronglyDropped,
} from './score.ts';
import { fixed, median, pct, percentile } from './stats.ts';

export const TARGETS = {
  ownerDroppedMax: 0.02,
  otherAcceptedMax: 0.05,
  tvSentMax: 0,
  addedLatencyMs: 50,
} as const;

const mark = (ok: boolean): string => (ok ? 'PASS' : 'FAIL');

export interface Verdicts {
  readonly ownerLong: { count: number; of: number; share: number; ok: boolean };
  readonly other: { count: number; of: number; share: number; ok: boolean };
}

export function callsTables(scores: readonly CallScore[]): { markdown: string; verdicts: Verdicts } {
  const lines: string[] = [];
  lines.push(
    '| Owner | locked at | owner >= 1 s: n | wrongly dropped | owner < 1 s: n | sent | dropped (unsure) | dropped (other) | other voice: n | wrongly accepted | asks |',
  );
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const score of scores) {
    const drop = wronglyDropped(score.ownerLong);
    const accepted = wronglyAccepted(score.other);
    lines.push(
      `| ${score.owner} | ${score.lockedAtS === undefined ? 'never' : `${score.lockedAtS.toFixed(1)} s`} | ${String(drop.of)} | ${String(drop.count)} (${pct(drop.share)}) | ${String(score.ownerShort.n)} | ${String(score.ownerShort.sent)} | ${String(score.ownerShort.droppedUnsure)} | ${String(score.ownerShort.droppedOther)} | ${String(accepted.of)} | ${String(accepted.count)} (${pct(accepted.share)}) | ${String(score.asks)} |`,
    );
  }
  const longs = addTallies(scores.map(score => score.ownerLong));
  const shorts = addTallies(scores.map(score => score.ownerShort));
  const others = addTallies(scores.map(score => score.other));
  const drop = wronglyDropped(longs);
  const accepted = wronglyAccepted(others);
  lines.push(
    `| **all (${String(scores.length)} calls)** |  | ${String(drop.of)} | **${String(drop.count)} (${pct(drop.share)})** | ${String(shorts.n)} | ${String(shorts.sent)} | ${String(shorts.droppedUnsure)} | ${String(shorts.droppedOther)} | ${String(accepted.of)} | **${String(accepted.count)} (${pct(accepted.share)})** | ${String(scores.reduce((sum, score) => sum + score.asks, 0))} |`,
  );
  const shortDropped = shorts.droppedOther + shorts.droppedUnsure;
  const shortHeard = shorts.n - shorts.noTurn - shorts.notSent;
  lines.push(
    '',
    `Owner under 1 s (the short-turn rule): ${String(shorts.sent)} sent, ${String(shorts.droppedUnsure)} dropped as unsure, ${String(shorts.droppedOther)} dropped as other, ${String(shorts.notSent)} ended without words, ${String(shorts.noTurn)} not heard as speech, of ${String(shorts.n)}; wrongly dropped ${String(shortDropped)} of ${String(shortHeard)} heard (${pct(shortHeard === 0 ? Number.NaN : shortDropped / shortHeard)}).`,
    `Owner utterances while the voiceprint was still being learned (not scored above): ${String(addTallies(scores.map(score => score.ownerLearning)).n)}.`,
    '',
    `Target owner >= 1 s wrongly dropped < ${pct(TARGETS.ownerDroppedMax, 0)}: **${mark(drop.share < TARGETS.ownerDroppedMax)}** (${String(drop.count)}/${String(drop.of)}). Target other voice accepted < ${pct(TARGETS.otherAcceptedMax, 0)}: **${mark(accepted.share < TARGETS.otherAcceptedMax)}** (${String(accepted.count)}/${String(accepted.of)}).`,
  );
  return {
    markdown: lines.join('\n'),
    verdicts: {
      ownerLong: { ...drop, ok: drop.share < TARGETS.ownerDroppedMax },
      other: { ...accepted, ok: accepted.share < TARGETS.otherAcceptedMax },
    },
  };
}

export function tvTable(runs: readonly TvRun[]): { markdown: string; ok: boolean } {
  const lines = [
    '| Run | TV level | music | TV turns heard | TV-only turns SENT | turns sent with owner + TV inside | TV turns dropped | ended without words | owner over TV: n | sent | dropped | asks |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const run of runs) {
    const tv = run.score.tvTurns;
    const owner = run.ownerOverTv;
    lines.push(
      `| ${run.label} | -${String(run.tvBelowDb)} dB | ${run.music ? 'yes' : 'no'} | ${String(tv.n)} | **${String(tv.sent)}** | ${String(tv.mixedSent)} | ${String(tv.dropped)} | ${String(tv.notSent)} | ${String(owner.n)} | ${String(owner.sent)} | ${String(owner.droppedOther + owner.droppedUnsure)} | ${String(run.score.asks)} |`,
    );
  }
  const ok =
    runs.length > 0 && runs.every(run => run.score.tvTurns.n > 0 && run.score.tvTurns.sent === TARGETS.tvSentMax);
  const leaked = runs.flatMap(run => run.leaks);
  const leakedWords = leaked.reduce((sum, leak) => sum + leak.tvWords, 0);
  const allWords = leaked.reduce((sum, leak) => sum + leak.words, 0);
  lines.push(
    '',
    `Turns sent with the owner's words AND TV speech inside: ${String(leaked.length)}; of their ${String(allWords)} words (4+ letters) ${String(leakedWords)} are words only the TV said (${pct(allWords === 0 ? Number.NaN : leakedWords / allWords)}).`,
  );
  lines.push(
    '',
    `Target 0 TV turns sent in every run: **${mark(ok)}** (${String(runs.reduce((sum, run) => sum + run.score.tvTurns.sent, 0))} sent over ${String(runs.length)} runs).`,
  );
  return { markdown: lines.join('\n'), ok };
}

/**
 * Gate 4's pass/fail: the question was asked, `me` was answered, the lock went back to `learning` and then `locked` again after the
 * answer, and the owner's words after it were sent. The TV turns after the answer stay report-only (table row 6).
 */
export function tvFirstFailures(first: TvFirst): string[] {
  const failures: string[] = [];
  if (first.askAtS === undefined) failures.push('the lock never asked who was speaking');
  if (first.answeredAtS === undefined) failures.push('the answer `me` was never sent');
  const locks = first.afterAnswerLockTimeline.map(item => item.lock);
  const learning = locks.indexOf('learning');
  if (learning < 0) failures.push('the lock did not go back to learning after the answer');
  else if (!locks.slice(learning + 1).includes('locked'))
    failures.push('the lock did not lock again after re-learning');
  if (!(first.ownerAfterAnswer.sent > 0)) failures.push('no owner utterance was sent after the answer');
  return failures;
}

export function tvFirstTable(first: TvFirst): string {
  const cover = first.enrolledOn;
  const before = first.ownerBeforeAnswer;
  const after = first.ownerAfterAnswer;
  return [
    '| Step | What happened |',
    '| --- | --- |',
    `| 1. TV talking, Talk pressed | the voiceprint was learned (\`locked\`) at ${first.lockedAtS === undefined ? 'never' : `${first.lockedAtS.toFixed(1)} s`} from ${cover.tv.toFixed(1)} s of TV, ${cover.owner.toFixed(1)} s of the owner, ${cover.other.toFixed(1)} s of a second person |`,
    `| 2. the owner speaks | ${String(before.n)} owner utterances before the answer: ${String(before.sent)} sent, ${String(before.droppedOther)} dropped as other, ${String(before.droppedUnsure)} dropped as unsure, ${String(before.notSent + before.noTurn)} not heard |`,
    `| 3. the question | ${first.askAtS === undefined ? 'NEVER ASKED' : `opened at ${first.askAtS.toFixed(1)} s`} |`,
    `| 4. answer \`me\` | ${first.answeredAtS === undefined ? 'not answered' : `sent at ${first.answeredAtS.toFixed(1)} s`}; lock after it: ${first.afterAnswerLockTimeline.map(item => `${item.lock} @ ${item.atS.toFixed(1)} s`).join(', ') || 'no change seen'} |`,
    `| 5. the owner again | ${String(after.n)} owner utterances after the answer: ${String(after.sent)} sent, ${String(after.droppedOther)} dropped as other, ${String(after.droppedUnsure)} dropped as unsure, ${String(after.notSent + after.noTurn)} not heard |`,
    `| 6. the TV again | ${String(first.tvAfterAnswer.n)} TV turns after the answer: ${String(first.tvAfterAnswer.sent)} sent, ${String(first.tvAfterAnswer.dropped)} dropped, ${String(first.tvAfterAnswer.notSent)} ended without words |`,
    '',
    renderRelearnLevels('Re-learning levels', first.levels),
    '',
    first.windowsReport,
  ].join('\n');
}

export function latencyTable(cell: LatencyCell): { markdown: string; addedMedian: number; addedP95: number } {
  const on = latencySummary([...cell.on.values()]);
  const off = latencySummary([...cell.off.values()]);
  const paired = pairedDifferences(cell);
  const addedMedian = median(paired);
  const addedP95 = percentile(paired, 0.95);
  return {
    addedMedian,
    addedP95,
    markdown: [
      '| Mode | n | median ms | p95 ms |',
      '| --- | --- | --- | --- |',
      `| lock OFF | ${String(off.n)} | ${off.median.toFixed(0)} | ${off.p95.toFixed(0)} |`,
      `| lock ON | ${String(on.n)} | ${on.median.toFixed(0)} | ${on.p95.toFixed(0)} |`,
      `| ON minus OFF, the same utterance (paired) | ${String(paired.length)} | ${addedMedian.toFixed(0)} | ${addedP95.toFixed(0)} |`,
      '',
      `Target added end-of-turn latency < ${String(TARGETS.addedLatencyMs)} ms (median of the paired difference): **${mark(addedMedian < TARGETS.addedLatencyMs)}** (${fixed(addedMedian, 0)} ms).`,
    ].join('\n'),
  };
}

/** The turns of one call as a table (who spoke inside each, and what became of it). */
export function turnDetailTable(label: string, details: readonly TurnDetail[]): string {
  const lines = [
    `#### ${label}, turn by turn`,
    '',
    '| Turn | from s | to s | owner s | other s | TV s | outcome | code | early / final verdict | best window | windows (other) | stage 2 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const row of details)
    lines.push(
      `| ${String(row.turn)} | ${row.fromS.toFixed(1)} | ${row.toS.toFixed(1)} | ${row.owner.toFixed(1)} | ${row.other.toFixed(1)} | ${row.tv.toFixed(1)} | ${row.outcome} | ${row.code ?? ''} | ${row.early ?? '-'} / ${row.final ?? '-'} | ${row.best === undefined ? '-' : row.best.toFixed(2)} | ${row.windows === undefined ? '-' : `${String(row.windows)} (${String(row.otherWindows ?? 0)})`} | ${row.stage === undefined ? '-' : row.stage.toFixed(2)} |`,
    );
  return lines.join('\n');
}
