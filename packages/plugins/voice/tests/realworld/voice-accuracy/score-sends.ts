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

/**
 * Extra messages per clip by WHEN each was sent, not by what it says: a message belongs to the clip whose `[at, nextAt)` holds
 * `(sent.at - t0) / 1000` (seconds on the mic's clock; the last clip runs on). A lone first half ("Our budget for dinner is")
 * that the text bucketing puts in the previous clip lands in its own clip here. A message before the first clip counts for it.
 */
export function splitsByTime(
  placed: readonly { name: string; at: number }[],
  sent: readonly { at: number }[],
  t0: number,
): { splits: number; perClip: Record<string, number> } {
  const counts = new Map<string, number>(placed.map(clip => [clip.name, 0]));
  for (const message of sent) {
    const seconds = (message.at - t0) / 1000;
    const clip = [...placed].reverse().find(each => seconds >= each.at) ?? placed[0];
    if (clip !== undefined) counts.set(clip.name, (counts.get(clip.name) ?? 0) + 1);
  }
  const perClip = Object.fromEntries([...counts].map(([name, n]) => [name, Math.max(0, n - 1)]));
  return { splits: Object.values(perClip).reduce((sum, n) => sum + n, 0), perClip };
}

if (import.meta.main) {
  const [refsPath, sentPath] = process.argv.slice(2);
  if (refsPath === undefined || sentPath === undefined)
    throw new Error('usage: bun score-sends.ts <refs.json> <browser-x.json>');
  const refs = JSON.parse(await Bun.file(refsPath).text()) as Record<string, string>;
  const run = JSON.parse(await Bun.file(sentPath).text()) as {
    sent: { message: string; at: number }[];
    t0?: number;
    placed?: { name: string; at: number }[];
  };
  const out = scoreSends(Object.keys(refs), refs, spoken(run.sent));
  console.log(out.lines.join('\n'));
  console.log(
    `pooled WER ${pct(out.pooledWer)}; ${String(out.messages)} messages; ${String(out.splits)} extra (split) messages`,
  );
  if (run.t0 !== undefined && run.placed !== undefined)
    console.log(`split by time: ${String(splitsByTime(run.placed, run.sent, run.t0).splits)} extra messages`);
}
