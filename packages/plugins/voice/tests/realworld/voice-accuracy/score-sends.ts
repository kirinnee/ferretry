/**
 * Scores what a stream SENT against the clips, in order: the "(voice mode on) " and "(voice) " tags are
 * stripped, and each message goes to the current clip or the next, whichever it matches better (messages come in clip order).
 */
import { pct, pooled, score, type Score } from './wer.ts';

export const spoken = (sent: readonly { message: string }[]): string[] =>
  sent
    .map(s => s.message)
    .map(m =>
      m
        .replace(/^\[[^\]]*\]\s*/u, '')
        .replace(/^\(voice mode on\)\s*/u, '')
        .replace(/^\(voice\)\s*/u, ''),
    );

export function scoreSends(
  names: readonly string[],
  refs: Record<string, string>,
  messages: readonly string[],
): { lines: string[]; pooledWer: number; messages: number; splits: number; scores: Score[] } {
  const buckets: string[][] = names.map(() => []);
  let current = 0;
  for (const message of messages) {
    while (current + 1 < names.length) {
      const here = score(refs[names[current] ?? ''] ?? '', [...(buckets[current] ?? []), message].join(' ')).wer;
      const next = score(refs[names[current + 1] ?? ''] ?? '', message).wer;
      // An empty current clip that matches worse than the next one was lost entirely.
      if (next < here && (buckets[current]?.length ?? 0) > 0) current += 1;
      else if (next < here && score(refs[names[current] ?? ''] ?? '', message).wer > 0.8) current += 1;
      else break;
    }
    buckets[current]?.push(message);
  }
  const scores: Score[] = [];
  const lines = ['| clip | messages | WER | heard |', '| --- | --- | --- | --- |'];
  names.forEach((name, index) => {
    const sent = buckets[index] ?? [];
    const s = score(refs[name] ?? '', sent.join(' '));
    scores.push(s);
    lines.push(`| ${name} | ${String(sent.length)} | ${pct(s.wer)} | ${sent.map(m => `"${m}"`).join(' + ')} |`);
  });
  const splits = buckets.reduce((sum, b) => sum + Math.max(0, b.length - 1), 0);
  return { lines, pooledWer: pooled(scores), messages: messages.length, splits, scores };
}

if (import.meta.main) {
  const [refsPath, sentPath] = process.argv.slice(2);
  if (refsPath === undefined || sentPath === undefined)
    throw new Error('usage: bun score-sends.ts <refs.json> <browser-x.json>');
  const refs = JSON.parse(await Bun.file(refsPath).text()) as Record<string, string>;
  const run = JSON.parse(await Bun.file(sentPath).text()) as { sent: { message: string }[] };
  const out = scoreSends(Object.keys(refs), refs, spoken(run.sent));
  console.log(out.lines.join('\n'));
  console.log(
    `pooled WER ${pct(out.pooledWer)}; ${String(out.messages)} messages; ${String(out.splits)} extra (split) messages`,
  );
}
