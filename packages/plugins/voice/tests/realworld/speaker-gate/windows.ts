/**
 * THE WINDOW TIER: the cosine of every 1.5 s window of a call (hop 0.75 s) against the voiceprint enrolled from the owner's opening,
 * labelled by who really speaks inside the window. A matcher that judges per window ("me" above one bar, "other" below another, "unsure"
 * between) is set from these distributions: the owner's, a second person's, a TV's, and the owner talking over the TV.
 */
import { RATE } from './mix.ts';
import type { SpeakerEmbedder } from '../../../contract/speaker.ts';
import { cosine } from './embedder-fallback.ts';
import type { Scenario } from './scenario.ts';
import { fixed, pct, spread } from './stats.ts';

const WINDOW_S = 1.5;
const HOP_S = 0.75;
type WindowClass = 'owner' | 'owner-over-tv' | 'other' | 'tv';
const CLASSES: readonly WindowClass[] = ['owner', 'owner-over-tv', 'other', 'tv'];

export interface WindowScore {
  readonly cls: WindowClass;
  readonly cosine: number;
  readonly owner: string;
  /** The other voice that speaks most inside the window (an `other` or `tv` window), when there is one. */
  readonly speaker?: string;
  /** `true` when the call had a music bed under the TV. */
  readonly music: boolean;
}

/** Seconds of each voice's speech inside [from, to], and which non-owner speaker speaks most of it. */
function speech(
  scenario: Scenario,
  from: number,
  to: number,
): Record<'owner' | 'other' | 'tv', number> & { speaker?: string } {
  const out: Record<'owner' | 'other' | 'tv', number> & { speaker?: string } = { owner: 0, other: 0, tv: 0 };
  let best = 0;
  for (const segment of scenario.segments) {
    const overlap = Math.min(to, segment.endS) - Math.max(from, segment.startS);
    if (overlap > 0) {
      out[segment.kind] += overlap;
      if (segment.kind !== 'owner' && overlap > best) {
        best = overlap;
        out.speaker = segment.speaker;
      }
    }
  }
  return out;
}

/** The class of a window by who speaks in it, or `undefined` when it is mostly silence or a blend the matcher has no answer for. */
function classOf(heard: Record<'owner' | 'other' | 'tv', number>): WindowClass | undefined {
  const { owner, other, tv } = heard;
  if (owner >= 0.75 && tv < 0.2 && other < 0.2) return 'owner';
  if (owner >= 0.75 && tv >= 0.4) return 'owner-over-tv';
  if (other >= 0.75 && owner < 0.2 && tv < 0.2) return 'other';
  if (tv >= 0.75 && owner < 0.2 && other < 0.2) return 'tv';
  return undefined;
}

export async function scoreWindows(
  scenario: Scenario,
  embedder: SpeakerEmbedder,
  options: { readonly enrolS?: number; readonly music?: boolean } = {},
): Promise<WindowScore[]> {
  const opening = scenario.segments.find(segment => segment.role === 'enrol');
  if (opening === undefined) return [];
  const enrolS = Math.min(options.enrolS ?? 3, opening.endS - opening.startS - 0.1);
  const slice = (from: number, length: number): Float32Array =>
    scenario.track.subarray(
      Math.round(from * RATE),
      Math.min(scenario.track.length, Math.round((from + length) * RATE)),
    );
  const voiceprint = await embedder.embed(slice(opening.startS + 0.1, enrolS));
  const rows: WindowScore[] = [];
  for (let from = opening.startS + enrolS + 0.1; from + WINDOW_S < scenario.durationS; from += HOP_S) {
    const heard = speech(scenario, from, from + WINDOW_S);
    const cls = classOf(heard);
    if (cls === undefined) continue;
    rows.push({
      cls,
      cosine: cosine(voiceprint, await embedder.embed(slice(from, WINDOW_S))),
      owner: scenario.owner,
      ...(heard.speaker === undefined ? {} : { speaker: heard.speaker }),
      music: options.music === true,
    });
  }
  return rows;
}

/** The distribution of each class, and what a pair of bars (`me` at or above `high`, `other` below `low`) does to it. */
export function renderWindows(
  rows: readonly WindowScore[],
  bars: readonly (readonly [low: number, high: number])[] = [
    [0.3, 0.4],
    [0.28, 0.38],
    [0.32, 0.42],
    [0.3, 0.45],
  ],
): string {
  const lines = [
    '| Class | n windows | min | p5 | p25 | median | p75 | p95 | max |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const cls of CLASSES) {
    const values = rows.filter(row => row.cls === cls).map(row => row.cosine);
    if (values.length === 0) continue;
    const quartile = (share: number): number =>
      [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(share * values.length))] as number;
    const stats = spread(values);
    lines.push(
      `| ${cls} | ${String(stats.n)} | ${fixed(stats.min)} | ${fixed(stats.p5)} | ${fixed(quartile(0.25))} | ${fixed(stats.p50)} | ${fixed(quartile(0.75))} | ${fixed(stats.p95)} | ${fixed(stats.max)} |`,
    );
  }
  lines.push('', 'What a pair of bars does (share of each class judged `me` / `unsure` / `other`):', '');
  lines.push(
    '| other below / me at or above | owner | owner over TV | other voice | TV |',
    '| --- | --- | --- | --- | --- |',
  );
  for (const [low, high] of bars) {
    const cell = (cls: WindowClass): string => {
      const values = rows.filter(row => row.cls === cls).map(row => row.cosine);
      if (values.length === 0) return 'n/a';
      const me = values.filter(value => value >= high).length / values.length;
      const other = values.filter(value => value < low).length / values.length;
      return `${pct(me, 0)} / ${pct(1 - me - other, 0)} / ${pct(other, 0)}`;
    };
    lines.push(
      `| ${fixed(low, 2)} / ${fixed(high, 2)} | ${cell('owner')} | ${cell('owner-over-tv')} | ${cell('other')} | ${cell('tv')} |`,
    );
  }
  return lines.join('\n');
}

/** The pairs of an owner and another voice that sound most alike: the worst few by 95th percentile (the ones no bar can separate). */
export function renderLookalikes(rows: readonly WindowScore[], top = 8): string {
  const groups = new Map<string, { owner: string; speaker: string; cls: string; values: number[] }>();
  for (const row of rows) {
    if (row.speaker === undefined || (row.cls !== 'other' && row.cls !== 'tv')) continue;
    const key = `${row.owner}|${row.speaker}|${row.cls}`;
    const group = groups.get(key) ?? { owner: row.owner, speaker: row.speaker, cls: row.cls, values: [] };
    group.values.push(row.cosine);
    groups.set(key, group);
  }
  const ranked = [...groups.values()]
    .filter(group => group.values.length >= 4)
    .map(group => ({ ...group, stats: spread(group.values) }))
    .sort((a, b) => b.stats.p95 - a.stats.p95)
    .slice(0, top);
  return [
    '| Owner | other voice | as | n windows | median | p95 | max |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...ranked.map(
      group =>
        `| ${group.owner} | ${group.speaker} | ${group.cls} | ${String(group.stats.n)} | ${fixed(group.stats.p50)} | ${fixed(group.stats.p95)} | ${fixed(group.stats.max)} |`,
    ),
  ].join('\n');
}
