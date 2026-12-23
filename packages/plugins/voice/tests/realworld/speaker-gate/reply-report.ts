/** The reply cell's tables (Markdown). Pure. */
import type { ReplyCell } from './cells.ts';
import { TARGETS } from './report.ts';
import { type ReplyScore, totalsOf } from './reply-score.ts';
import { pct } from './stats.ts';

const mark = (ok: boolean): string => (ok ? 'PASS' : 'FAIL');

/** The synthetic owner's calls (the reply voice, enrolled on its own sentences) against the recorded voices'. */
const isSynthetic = (score: ReplyScore): boolean => score.owner.startsWith('kokoro');

export function replyTables(cell: ReplyCell): { markdown: string; ok: boolean; failures: string[] } {
  const totals = totalsOf(cell.scores);
  const lines: string[] = [];
  const failures: string[] = [];
  const ownerOk = totals.ownerDropped.share < TARGETS.ownerDroppedMax;
  const otherOk = totals.otherAccepted.share < TARGETS.otherAcceptedMax;
  const tvOk = totals.tvTurnsSent === 0;
  if (!ownerOk)
    failures.push(
      `reply: owner phrases wrongly dropped ${String(totals.ownerDropped.count)}/${String(totals.ownerDropped.of)}`,
    );
  if (!otherOk)
    failures.push(
      `reply: other voice accepted ${String(totals.otherAccepted.count)}/${String(totals.otherAccepted.of)}`,
    );
  if (!tvOk) failures.push(`reply: ${String(totals.tvTurnsSent)} TV turns sent over the reply`);
  lines.push(
    '| Question (over a playing reply) | Result | n | Target | |',
    '| --- | --- | --- | --- | --- |',
    `| owner phrases wrongly dropped (his voice over the reply, alone and with the TV on) | ${String(totals.ownerDropped.count)} (${pct(totals.ownerDropped.share)}) | ${String(totals.ownerDropped.of)} | < ${pct(TARGETS.ownerDroppedMax, 0)} | **${mark(ownerOk)}** |`,
    `| second person's phrases sent as his turn | ${String(totals.otherAccepted.count)} (${pct(totals.otherAccepted.share)}) | ${String(totals.otherAccepted.of)} | < ${pct(TARGETS.otherAcceptedMax, 0)} | **${mark(otherOk)}** |`,
    `| TV turns sent as his turn (continuous TV over the reply, with and without him talking) | ${String(totals.tvTurnsSent)} (+ ${String(totals.tvTurnsMixedSent)} mixed with his words) | ${String(totals.tvTurns)} TV turns, ${String(cell.scores.length)} calls | 0 | **${mark(tvOk)}** |`,
    `| TV short phrases sent as his turn | ${String(totals.tvPhrasesAccepted.count)} (${pct(totals.tvPhrasesAccepted.share)}) | ${String(totals.tvPhrasesAccepted.of)} | (report only) | |`,
    '',
    '### The same, by kind of owner',
    '',
    '| Owner voice | calls | owner phrases dropped | second person accepted | TV turns sent / TV turns | TV phrases sent |',
    '| --- | --- | --- | --- | --- | --- |',
    ...[
      ['recorded LibriSpeech voices (phrases as spoken)', cell.scores.filter(score => !isSynthetic(score))],
      [
        'synthetic owner (reply voice; exact phrases "Yes, do it." "No, the other one." "Stop.")',
        cell.scores.filter(isSynthetic),
      ],
    ].map(([name, scores]) => {
      const t = totalsOf(scores as ReplyScore[]);
      return `| ${name as string} | ${String((scores as ReplyScore[]).length)} | ${String(t.ownerDropped.count)}/${String(t.ownerDropped.of)} (${pct(t.ownerDropped.share)}) | ${String(t.otherAccepted.count)}/${String(t.otherAccepted.of)} (${pct(t.otherAccepted.share)}) | ${String(t.tvTurnsSent)}/${String(t.tvTurns)} | ${String(t.tvPhrasesAccepted.count)}/${String(t.tvPhrasesAccepted.of)} |`;
    }),
    '',
    '### By episode kind (all calls)',
    '',
    '| Kind | replies | phrases over the reply: n | sent | dropped as other | dropped unsure | ended without words | not heard | stop-and-wait sent | stop-word turns | page would cut |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const [kind, slot] of totals.byKind)
    lines.push(
      `| ${kind} | ${String(slot.episodes)} | ${String(slot.phrases.n)} | ${String(slot.phrases.sent)} | ${String(slot.phrases.droppedOther)} | ${String(slot.phrases.droppedUnsure)} | ${String(slot.phrases.notSent)} | ${String(slot.phrases.noTurn)} | ${String(slot.stopAndWait)} | ${String(slot.stopTurns)} | ${String(slot.pageCuts)} |`,
    );
  lines.push(
    '',
    'A stop-and-wait is expected once per `owner-stop` reply and never in any other. "Page would cut": of the turns whose live words held a stop word, those whose first verdict was not `other` (the page drops a stop word on `other`); the stream tier has no page, so this is the verdict the page would have read, not a measured cut.',
    '',
    '### Per owner',
    '',
    '| Owner | locked at | replies | owner phrases over the reply | wrongly dropped | other phrases over the reply | accepted | TV turns | TV sent | mixed sent | stop-and-wait (owner-stop / elsewhere) | reply sound |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const score of cell.scores) lines.push(ownerRow(score));
  lines.push(
    '',
    '### Phrases the cell had to work with',
    '',
    '| Voice | stop | answer | short | examples |',
    '| --- | --- | --- | --- | --- |',
  );
  for (const [speaker, counts] of cell.banks)
    lines.push(
      `| ${speaker} | ${String(counts.stop)} | ${String(counts.answer)} | ${String(counts.short)} | ${(cell.bankExamples.get(speaker) ?? []).join('; ')} |`,
    );
  return { markdown: lines.join('\n'), ok: failures.length === 0, failures };
}

function ownerRow(score: ReplyScore): string {
  const of = (...kinds: string[]) => score.kinds.filter(each => kinds.includes(each.kind));
  const ownerPhrases = of('owner', 'both');
  const n = ownerPhrases.reduce((sum, each) => sum + each.phrases.n - each.phrases.noTurn - each.phrases.notSent, 0);
  const dropped = ownerPhrases.reduce((sum, each) => sum + each.phrases.droppedOther + each.phrases.droppedUnsure, 0);
  const other = of('other');
  const otherN = other.reduce((sum, each) => sum + each.phrases.n - each.phrases.noTurn - each.phrases.notSent, 0);
  const otherSent = other.reduce((sum, each) => sum + each.phrases.sent, 0);
  const tv = of('tv', 'both');
  const stopOwn = of('owner-stop').reduce((sum, each) => sum + each.stopAndWait, 0);
  const stopElse = score.kinds
    .filter(each => each.kind !== 'owner-stop')
    .reduce((sum, each) => sum + each.stopAndWait, 0);
  return `| ${score.owner} | ${score.lockedAtS === undefined ? 'never' : `${score.lockedAtS.toFixed(1)} s`} | ${String(score.kinds.reduce((sum, each) => sum + each.episodes, 0))} | ${String(n)} | ${String(dropped)} (${pct(n === 0 ? Number.NaN : dropped / n)}) | ${String(otherN)} | ${String(otherSent)} (${pct(otherN === 0 ? Number.NaN : otherSent / otherN)}) | ${String(tv.reduce((sum, each) => sum + each.tvTurns.n, 0))} | ${String(tv.reduce((sum, each) => sum + each.tvTurns.sent, 0))} | ${String(tv.reduce((sum, each) => sum + each.tvTurns.mixedSent, 0))} | ${String(stopOwn)} / ${String(stopElse)} | ${score.replyS.toFixed(0)} s in ${String(score.replyRuns)} runs |`;
}

/** One line per phrase over a reply: what it said and what the machine did (for reading a failure). */
export function replyDetail(cell: ReplyCell): string {
  const out = ['| Owner | kind | phrase | over the reply | outcome |', '| --- | --- | --- | --- | --- |'];
  for (const score of cell.scores)
    for (const kind of score.kinds)
      for (const fate of kind.fates)
        out.push(
          `| ${score.owner} | ${kind.kind} | ${fate.text.replaceAll('|', '/')} | ${fate.over ? 'yes' : 'no'} | ${fate.fate}${fate.code === undefined ? '' : ` (${fate.code})`} |`,
        );
  return out.join('\n');
}
