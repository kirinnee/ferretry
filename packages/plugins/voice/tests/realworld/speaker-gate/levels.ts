/**
 * THE LEVEL OF A VOICE OVER THE ONE THROWN AWAY. After the person says `me` the lock learns again, but only from windows clearly
 * louder than the voice it threw away (`relearnLoudDb`). This measures that rule's input from a TV-first call: every 1.5 s window
 * (hop 0.75 s, the stream's own) after the answer, as dB over the median level of the windows before the answer (those were the
 * TV the lock enrolled on), for the owner's windows and for the TV's. Pure, from per-unit loudness (40 ms RMS per unit): the stream
 * tier reads it off the track, the rig tier off what the phone sent up (after Chrome's AGC and noise suppression).
 */
import { percentile } from './stats.ts';
import type { Segment } from './scenario.ts';

const UNIT_S = 0.04;
const WINDOW_UNITS = 38;
const HOP_UNITS = 19;

interface LevelSpread {
  readonly n: number;
  readonly p5: number;
  readonly p25: number;
  readonly p50: number;
  readonly p75: number;
  readonly p95: number;
  readonly max: number;
}

export interface RelearnLevels {
  /** The median level (dB, full scale 0) of the windows before the answer: the thrown voice. */
  readonly thrownDb: number;
  /** The owner's windows after the answer, in dB over `thrownDb`. */
  readonly owner: LevelSpread;
  /** The TV's windows after the answer (no owner in them), in dB over `thrownDb`. */
  readonly tv: LevelSpread;
  /** Seconds of the owner's speech between the answer and the lock being locked again (undefined when it never was). */
  readonly ownerSpeechToRelock: number | undefined;
}

const dbOf = (rms: readonly number[], from: number, to: number): number => {
  let energy = 0;
  let n = 0;
  for (let unit = from; unit < to && unit < rms.length; unit += 1) {
    energy += (rms[unit] as number) ** 2;
    n += 1;
  }
  return n === 0 ? -120 : 10 * Math.log10(Math.max(1e-12, energy / n));
};

const overlap = (segments: readonly Segment[], kind: Segment['kind'], fromS: number, toS: number): number =>
  segments
    .filter(segment => segment.kind === kind)
    .reduce((sum, segment) => sum + Math.max(0, Math.min(toS, segment.endS) - Math.max(fromS, segment.startS)), 0);

const spread = (values: readonly number[]): LevelSpread => ({
  n: values.length,
  p5: percentile(values, 0.05),
  p25: percentile(values, 0.25),
  p50: percentile(values, 0.5),
  p75: percentile(values, 0.75),
  p95: percentile(values, 0.95),
  max: values.length === 0 ? Number.NaN : values.reduce((top, value) => Math.max(top, value), -Infinity),
});

export function relearnLevels(
  rms: readonly number[],
  segments: readonly Segment[],
  answeredAtS: number | undefined,
  relockAtS: number | undefined,
): RelearnLevels | undefined {
  if (answeredAtS === undefined) return undefined;
  const before: number[] = [];
  const owner: number[] = [];
  const tv: number[] = [];
  const answered = Math.round(answeredAtS / UNIT_S);
  const levels: { start: number; db: number }[] = [];
  for (let start = 0; start + WINDOW_UNITS <= rms.length; start += HOP_UNITS)
    levels.push({ start, db: dbOf(rms, start, start + WINDOW_UNITS) });
  for (const level of levels) {
    const fromS = level.start * UNIT_S;
    const toS = fromS + WINDOW_UNITS * UNIT_S;
    const ownerShare = overlap(segments, 'owner', fromS, toS) / (WINDOW_UNITS * UNIT_S);
    const tvShare = overlap(segments, 'tv', fromS, toS) / (WINDOW_UNITS * UNIT_S);
    if (level.start + WINDOW_UNITS <= answered) {
      if (tvShare >= 0.5 && ownerShare < 0.1) before.push(level.db);
    } else if (level.start >= answered) {
      if (ownerShare >= 0.5) owner.push(level.db);
      else if (tvShare >= 0.5 && ownerShare < 0.1) tv.push(level.db);
    }
  }
  if (before.length === 0) return undefined;
  const thrown = percentile(before, 0.5);
  const ownerSpeech =
    relockAtS === undefined
      ? undefined
      : segments
          .filter(segment => segment.kind === 'owner')
          .reduce(
            (sum, segment) =>
              sum + Math.max(0, Math.min(relockAtS, segment.endS) - Math.max(answeredAtS, segment.startS)),
            0,
          );
  return {
    thrownDb: thrown,
    owner: spread(owner.map(db => db - thrown)),
    tv: spread(tv.map(db => db - thrown)),
    ownerSpeechToRelock: ownerSpeech,
  };
}

export function renderRelearnLevels(label: string, levels: RelearnLevels | undefined): string {
  if (levels === undefined) return `${label}: no answer, or no thrown-voice windows to measure from.`;
  const row = (name: string, spreadOf: LevelSpread): string =>
    `| ${name} | ${String(spreadOf.n)} | ${spreadOf.p5.toFixed(1)} | ${spreadOf.p25.toFixed(1)} | ${spreadOf.p50.toFixed(1)} | ${spreadOf.p75.toFixed(1)} | ${spreadOf.p95.toFixed(1)} | ${spreadOf.max.toFixed(1)} |`;
  return [
    `${label}: the thrown voice's windows sit at ${levels.thrownDb.toFixed(1)} dBFS (median). After the answer, window level over it (dB):`,
    '',
    '| Windows | n | p5 | p25 | p50 | p75 | p95 | max |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    row('the owner', levels.owner),
    row('the TV', levels.tv),
    '',
    levels.ownerSpeechToRelock === undefined
      ? 'The lock was not locked again.'
      : `Owner speech between the answer and the lock being locked again: ${levels.ownerSpeechToRelock.toFixed(1)} s.`,
  ].join('\n');
}

// ---- per window: the voice's distance from the thrown print, and which rule turned an owner window away --------------------------

export interface WindowRow {
  readonly who: 'owner' | 'tv';
  /** Where the window starts, in seconds of the call. */
  readonly startS: number;
  /** Cosine to the thrown print (the TV-enrolled voice), and the level gap over it (dB). */
  readonly cos: number;
  readonly gapDb: number;
}

const WINDOW_SAMPLES = 24_000;
const HOP_SAMPLES = 12_000;

/**
 * Every 1.5 s window after the answer, embedded, against the voice the lock was learned on: the mean of the embeddings of the TV-only
 * windows before the answer (the enrolment, as far as it can be rebuilt from outside the lock). The per-window cosines and level gaps
 * are what a re-learn rule has to separate the owner from the TV with.
 */
export async function relearnWindowRows(
  pcm: Float32Array,
  segments: readonly Segment[],
  answeredAtS: number,
  embed: (samples: Float32Array) => Promise<Float32Array>,
): Promise<{ rows: WindowRow[]; thrownDb: number } | undefined> {
  const before: { embedding: Float32Array; db: number }[] = [];
  const after: { who: 'owner' | 'tv'; startS: number; embedding: Float32Array; db: number }[] = [];
  const energyDb = (samples: Float32Array): number => {
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    return 10 * Math.log10(Math.max(1e-12, energy / Math.max(1, samples.length)));
  };
  for (let start = 0; start + WINDOW_SAMPLES <= pcm.length; start += HOP_SAMPLES) {
    const fromS = start / 16_000;
    const toS = fromS + 1.5;
    const ownerShare = overlap(segments, 'owner', fromS, toS) / 1.5;
    const tvShare = overlap(segments, 'tv', fromS, toS) / 1.5;
    const tvOnly = tvShare >= 0.5 && ownerShare < 0.1;
    const isBefore = toS <= answeredAtS;
    const who = ownerShare >= 0.5 ? 'owner' : tvOnly ? 'tv' : undefined;
    if ((isBefore && !tvOnly) || (!isBefore && (fromS < answeredAtS || who === undefined))) continue;
    const samples = pcm.subarray(start, start + WINDOW_SAMPLES);
    const embedding = await embed(samples);
    const db = energyDb(samples);
    if (isBefore) before.push({ embedding, db });
    else after.push({ who: who as 'owner' | 'tv', startS: fromS, embedding, db });
  }
  if (before.length === 0) return undefined;
  const sum = new Float32Array(before[0]?.embedding.length ?? 0);
  for (const each of before)
    for (const [index, value] of each.embedding.entries()) sum[index] = (sum[index] ?? 0) + value;
  const norm = Math.sqrt(sum.reduce((total, value) => total + value * value, 0)) || 1;
  const thrown = sum.map(value => value / norm);
  const thrownDb = percentile(
    before.map(each => each.db),
    0.5,
  );
  return {
    thrownDb,
    rows: after.map(each => ({
      who: each.who,
      startS: each.startS,
      cos:
        each.embedding.reduce((total, value, index) => total + value * (thrown[index] ?? 0), 0) /
        (Math.sqrt(each.embedding.reduce((t, v) => t + v * v, 0)) || 1),
      gapDb: each.db - thrownDb,
    })),
  };
}

/** The distributions and the rule each owner window met (thrown bar .40 on the cosine, the level bar on the gap). */
export function renderWindowRows(
  label: string,
  report: { rows: readonly WindowRow[]; thrownDb: number } | undefined,
  thrownScore: number,
  levelBars: readonly number[],
): string {
  if (report === undefined) return `${label}: no TV-only windows before the answer to build the thrown print from.`;
  const pick = (who: 'owner' | 'tv'): WindowRow[] => report.rows.filter(row => row.who === who);
  const dist = (values: readonly number[]): string =>
    values.length === 0 ? 'n/a' : [0.05, 0.25, 0.5, 0.75, 0.95].map(p => percentile(values, p).toFixed(2)).join(' / ');
  const lines = [
    `${label} (the thrown print rebuilt from the TV-only windows before the answer; level gap over the thrown voice at ${report.thrownDb.toFixed(1)} dBFS):`,
    '',
    '| Windows after the answer | n | cosine to the thrown print p5 / p25 / p50 / p75 / p95 | cosine >= ' +
      thrownScore.toFixed(2) +
      ' (looks like the thrown voice) |',
    '| --- | --- | --- | --- |',
  ];
  for (const who of ['owner', 'tv'] as const) {
    const rows = pick(who);
    lines.push(
      `| ${who} | ${String(rows.length)} | ${dist(rows.map(row => row.cos))} | ${String(rows.filter(row => row.cos >= thrownScore).length)} (${rows.length === 0 ? 'n/a' : ((rows.filter(row => row.cos >= thrownScore).length / rows.length) * 100).toFixed(0)}%) |`,
    );
  }
  lines.push(
    '',
    'Which rule turned each OWNER window away, and what the same rules let through of the TV:',
    '',
    '| Level bar (dB) | owner windows counted | rejected by the thrown bar only | rejected by the level bar only | rejected by both | TV windows that would count |',
    '| --- | --- | --- | --- | --- | --- |',
  );
  const owner = pick('owner');
  const tv = pick('tv');
  for (const bar of levelBars) {
    const counted = owner.filter(row => row.cos < thrownScore && row.gapDb >= bar).length;
    const byThrown = owner.filter(row => row.cos >= thrownScore && row.gapDb >= bar).length;
    const byLevel = owner.filter(row => row.cos < thrownScore && row.gapDb < bar).length;
    const both = owner.filter(row => row.cos >= thrownScore && row.gapDb < bar).length;
    const tvIn = tv.filter(row => row.cos < thrownScore && row.gapDb >= bar).length;
    lines.push(
      `| ${String(bar)} | ${String(counted)}/${String(owner.length)} | ${String(byThrown)} | ${String(byLevel)} | ${String(both)} | ${String(tvIn)}/${String(tv.length)} |`,
    );
  }
  return lines.join('\n');
}

// ---- a candidate re-learn rule, on the windows measured above -----------------------------------------------------------------

export interface RelearnRule {
  readonly name: string;
  /** A window this far over the thrown voice counts whatever its cosine (Infinity: no such clause). */
  readonly clearDb: number;
  /** ... or this far over it AND under `cosBar` to the thrown print. */
  readonly gapDb: number;
  readonly cosBar: number;
}

/** Seconds of the owner's own speech between `from` and `to` (the call's seconds). */
const ownerSpeech = (segments: readonly Segment[], from: number, to: number): number =>
  segments
    .filter(segment => segment.kind === 'owner')
    .reduce((sum, segment) => sum + Math.max(0, Math.min(to, segment.endS) - Math.max(from, segment.startS)), 0);

/** For each rule: owner and TV windows counted, and the owner's speech needed to gather `needS` seconds of counted windows (each window brings 0.75 s). */
export function renderRules(
  report: { rows: readonly WindowRow[] } | undefined,
  segments: readonly Segment[],
  answeredAtS: number,
  rules: readonly RelearnRule[],
  needS = 3,
): string {
  if (report === undefined) return 'No windows to apply the rules to.';
  const owner = report.rows.filter(row => row.who === 'owner');
  const tv = report.rows.filter(row => row.who === 'tv');
  const counts =
    (rule: RelearnRule) =>
    (row: WindowRow): boolean =>
      row.gapDb >= rule.clearDb || (row.gapDb >= rule.gapDb && row.cos < rule.cosBar);
  const lines = [
    '| Rule | owner windows counted | TV windows counted | owner speech needed for ' +
      String(needS) +
      ' s of counted windows |',
    '| --- | --- | --- | --- |',
  ];
  for (const rule of rules) {
    const counted = counts(rule);
    let gathered = 0;
    let needed: number | undefined;
    for (const row of owner) {
      if (!counted(row)) continue;
      gathered += 0.75;
      if (gathered >= needS) {
        needed = ownerSpeech(segments, answeredAtS, row.startS + 1.5);
        break;
      }
    }
    lines.push(
      `| ${rule.name} | ${String(owner.filter(counted).length)}/${String(owner.length)} | ${String(tv.filter(counted).length)}/${String(tv.length)} | ${needed === undefined ? 'not reached' : `${needed.toFixed(1)} s`} |`,
    );
  }
  return lines.join('\n');
}
