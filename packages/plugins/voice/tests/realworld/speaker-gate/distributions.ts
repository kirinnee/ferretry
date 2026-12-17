/**
 * THE SCORE TIER: how far apart the machine's voiceprints put the owner, a second person and a TV, at each length of speech,
 * read straight from the embedder (no stream, no speech-to-text), so the matcher's constants can be set from numbers. The audio
 * is the scenario's rendered track (each voice through its own room, the TV band-limited and quieter), so the cosines are the
 * ones a call in a room would produce, not clean-studio ones.
 */
import { RATE } from './mix.ts';
import type { Library } from './clips.ts';
import { cosine } from './embedder-fallback.ts';
import type { SpeakerEmbedder } from '../../../contract/speaker.ts';
import { buildCall, type Scenario } from './scenario.ts';
import {
  equalErrorRate,
  fixed,
  median,
  pct,
  percentile,
  shareAtOrAbove,
  shareBelow,
  spread,
  thresholdForFar,
} from './stats.ts';

/** The lengths of speech a turn can have when it is judged (the matcher judges early, while the turn is open, and again at its end). */
const LENGTHS_S = [0.6, 1, 1.5, 2.5, 4] as const;
/** The voiceprint's learning length candidates: how much of the opening is used to enrol. */
export const ENROL_S = [3, 4, 6] as const;

type Class = 'owner' | 'other' | 'tv' | 'owner-over-tv';

export interface ScoreRow {
  readonly enrolS: number;
  readonly owner: string;
  readonly cls: Class;
  readonly lengthS: number;
  readonly cosine: number;
  /** The embedder's wall time for this embedding (ms). */
  readonly ms: number;
}

const overlaps = (aStart: number, aEnd: number, bStart: number, bEnd: number): boolean =>
  aStart < bEnd && bStart < aEnd;

/** Cosines for one owner: a call with a second person, and a call with a TV (the owner talking over it now and then). */
export async function scoreOwner(
  library: Library,
  embedder: SpeakerEmbedder,
  owner: string,
  seed: number,
  log: (line: string) => void,
): Promise<ScoreRow[]> {
  const rows: ScoreRow[] = [];
  const calls: { scenario: Scenario; tv: boolean }[] = [
    { scenario: buildCall(library, { owner, seed, ownerLong: 14, ownerShort: 10, otherLong: 12 }), tv: false },
    {
      scenario: buildCall(library, {
        owner,
        seed: seed + 100,
        ownerLong: 6,
        ownerShort: 4,
        otherLong: 0,
        tv: { startS: 0, seconds: 120, music: true },
      }),
      tv: true,
    },
  ];
  for (const { scenario, tv } of calls) {
    const track = scenario.track;
    const slice = (fromS: number, lengthS: number): Float32Array =>
      track.subarray(Math.round(fromS * RATE), Math.min(track.length, Math.round((fromS + lengthS) * RATE)));
    const timed = async (samples: Float32Array): Promise<{ vector: Float32Array; ms: number }> => {
      const at = performance.now();
      const vector = await embedder.embed(samples);
      return { vector, ms: performance.now() - at };
    };
    const opening = scenario.segments.find(segment => segment.role === 'enrol');
    if (opening === undefined) continue;
    for (const enrolS of ENROL_S) {
      // The TV call enrols on the opening over the TV bed too (the owner speaks first, the TV is already on).
      const enrolment = (
        await timed(slice(opening.startS + 0.1, Math.min(enrolS, opening.endS - opening.startS - 0.1)))
      ).vector;
      for (const segment of scenario.segments) {
        if (segment.role === 'enrol') continue;
        const cls: Class | undefined =
          segment.kind === 'owner' ? (tv ? 'owner-over-tv' : 'owner') : segment.kind === 'other' ? 'other' : undefined;
        if (cls === undefined) continue;
        const available = segment.endS - segment.startS;
        for (const lengthS of LENGTHS_S) {
          if (available < lengthS + 0.05) continue;
          const crop = await timed(slice(segment.startS + 0.05, lengthS));
          rows.push({ enrolS, owner, cls, lengthS, cosine: cosine(enrolment, crop.vector), ms: crop.ms });
        }
      }
      if (tv) {
        // The TV alone: windows where neither the owner nor a second person speaks (a margin each side).
        const quiet = scenario.segments.filter(segment => segment.kind !== 'tv');
        for (let from = 4; from + 4.2 < scenario.durationS - 2; from += 3.1) {
          for (const lengthS of LENGTHS_S) {
            const clash = quiet.some(segment =>
              overlaps(from, from + lengthS, segment.startS - 0.4, segment.endS + 0.6),
            );
            if (clash) continue;
            const crop = await timed(slice(from, lengthS));
            rows.push({ enrolS, owner, cls: 'tv', lengthS, cosine: cosine(enrolment, crop.vector), ms: crop.ms });
          }
        }
      }
    }
    log(`scores ${owner}${tv ? ' (tv)' : ''}: ${String(rows.length)} rows so far`);
  }
  return rows;
}

interface Cell {
  readonly cls: Class;
  readonly lengthS: number;
  readonly n: number;
  readonly min: number;
  readonly p5: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
}

function distributionTable(rows: readonly ScoreRow[], enrolS: number): Cell[] {
  const cells: Cell[] = [];
  for (const cls of ['owner', 'other', 'tv', 'owner-over-tv'] as const)
    for (const lengthS of LENGTHS_S) {
      const values = rows
        .filter(row => row.enrolS === enrolS && row.cls === cls && row.lengthS === lengthS)
        .map(row => row.cosine);
      if (values.length === 0) continue;
      cells.push({ cls, lengthS, ...spread(values) });
    }
  return cells;
}

/** The threshold advice per length: what accepts the owner at most `maxFrr` of the time and what that lets the impostors do. */
interface Advice {
  readonly lengthS: number;
  readonly nOwner: number;
  readonly nImpostor: number;
  readonly eer: number;
  readonly eerThreshold: number;
  /** The highest threshold that still rejects the owner at most `maxFrr` of the time, and the false accepts of `other` / `tv` there. */
  readonly atFrr: { threshold: number; frr: number; farOther: number; farTv: number };
  /** The lowest threshold that accepts an impostor at most `maxFar` of the time, and what it costs the owner. */
  readonly atFar: { threshold: number; frr: number; far: number } | undefined;
}

function advise(rows: readonly ScoreRow[], enrolS: number, maxFrr = 0.02, maxFar = 0.03): Advice[] {
  return LENGTHS_S.flatMap(lengthS => {
    const pick = (cls: Class): number[] =>
      rows.filter(row => row.enrolS === enrolS && row.cls === cls && row.lengthS === lengthS).map(row => row.cosine);
    const owner = [...pick('owner'), ...pick('owner-over-tv')];
    const other = pick('other');
    const tv = pick('tv');
    const impostor = [...other, ...tv];
    if (owner.length === 0 || impostor.length === 0) return [];
    const { eer, threshold } = equalErrorRate(owner, impostor);
    const frrThreshold = percentile(owner, maxFrr);
    return [
      {
        lengthS,
        nOwner: owner.length,
        nImpostor: impostor.length,
        eer,
        eerThreshold: threshold,
        atFrr: {
          threshold: frrThreshold,
          frr: shareBelow(owner, frrThreshold),
          farOther: shareAtOrAbove(other, frrThreshold),
          farTv: shareAtOrAbove(tv, frrThreshold),
        },
        atFar: thresholdForFar(owner, impostor, maxFar),
      },
    ];
  });
}

export function renderDistributions(rows: readonly ScoreRow[]): string {
  const lines: string[] = [];
  for (const enrolS of ENROL_S) {
    lines.push(`### Cosine to the voiceprint, enrolled on the first ${String(enrolS)} s of the opening`, '');
    lines.push(
      '| Class | Length | n | min | p5 | median | p95 | max |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const cell of distributionTable(rows, enrolS))
      lines.push(
        `| ${cell.cls} | ${String(cell.lengthS)} s | ${String(cell.n)} | ${fixed(cell.min)} | ${fixed(cell.p5)} | ${fixed(cell.p50)} | ${fixed(cell.p95)} | ${fixed(cell.max)} |`,
      );
    lines.push('', 'Threshold advice (owner = alone + over the TV; impostors = second person + TV):', '');
    lines.push(
      '| Length | n owner | n impostor | EER | at EER | thr for owner FRR 2% | FRR | other accepted | TV accepted | thr for impostor FAR 3% | owner FRR there |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const item of advise(rows, enrolS))
      lines.push(
        `| ${String(item.lengthS)} s | ${String(item.nOwner)} | ${String(item.nImpostor)} | ${pct(item.eer)} | ${fixed(item.eerThreshold)} | ${fixed(item.atFrr.threshold)} | ${pct(item.atFrr.frr)} | ${pct(item.atFrr.farOther)} | ${pct(item.atFrr.farTv)} | ${item.atFar === undefined ? 'n/a' : fixed(item.atFar.threshold)} | ${item.atFar === undefined ? 'n/a' : pct(item.atFar.frr)} |`,
      );
    lines.push('');
  }
  const times = rows.map(row => row.ms);
  lines.push(
    `Embedding time (the embedder alone, one thread): median ${median(times).toFixed(0)} ms, p95 ${percentile(times, 0.95).toFixed(0)} ms over ${String(times.length)} embeddings.`,
    '',
  );
  return lines.join('\n');
}
