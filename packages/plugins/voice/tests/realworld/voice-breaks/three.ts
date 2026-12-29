/**
 * Whose is each gap: made late, sent late or played late? And what would a store of finished sound ahead have covered? A pure sum over the
 * `detail-<cell>-<n>.json` files a run writes (no new run). `bun three.ts <detail files...>`.
 *
 * Three clocks per unit with sound: MADE (the piece that holds its first sound was ready in the daemon), SENT (the unit left the machine), PLAYED
 * (the page called start, and when it is due to be heard). A gap is where a unit is due to play more than 30 ms after the last one ended.
 *  - played late: the unit took longer to reach the page than the usual (median + 60 ms);
 *  - sent late: the first sound of the unit was made at least 350 ms before it was sent (it waited in the machine);
 *  - made late: otherwise, the voice made it just in time for it to go and no sooner.
 * A store of S seconds: the first sound is held back S seconds and every later unit is scheduled as the player does (not before it arrives plus the
 * player's 150 ms lead, and back to back after the last), so the same arrivals give the gaps they would have given with that store.
 */
import { readFileSync } from 'node:fs';

const LEAD_MS = 150;
const GAP_MS = 30;

interface Detail {
  wroteAt: number;
  speakAt: number[];
  spoke: { at: number; engine: string; seconds: number; audioSeconds: number }[];
  sent: { at: number; packets: number }[];
  audio: { kind: 'start' | 'stop'; at: number; heardAt?: number; seconds?: number }[];
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

for (const path of process.argv.slice(2)) {
  const detail = JSON.parse(readFileSync(path, 'utf8')) as Detail;
  const starts = detail.audio.filter(entry => entry.kind === 'start').sort((a, b) => a.at - b.at);
  const sent = [...detail.sent].sort((a, b) => a.at - b.at);
  const n = Math.min(starts.length, sent.length);
  // The audio of a piece, accumulated: unit i opens at 200 ms * i of the reply's sound (a unit holds 200 ms, a line's last one fewer: close enough for who).
  const pieces = detail.spoke.map(piece => ({ madeAt: piece.at, audioMs: piece.audioSeconds * 1000 }));
  let acc = 0;
  const ends = pieces.map(piece => (acc += piece.audioMs));
  const madeOf = (unit: number): number => {
    const at = unit * 200 + 1;
    const index = ends.findIndex(end => end >= at);
    return (pieces[index < 0 ? pieces.length - 1 : index] as { madeAt: number }).madeAt;
  };
  const transit = starts.slice(0, n).map((entry, index) => entry.at - (sent[index] as { at: number }).at);
  const usual = median(transit);
  const causes = { made: 0, sent: 0, played: 0 };
  const rows: string[] = [];
  let end = 0;
  for (let index = 0; index < n; index += 1) {
    const entry = starts[index] as { at: number; heardAt?: number; seconds?: number };
    const heard = entry.heardAt ?? entry.at;
    if (index > 0 && heard - end > GAP_MS) {
      const gap = heard - end;
      const wait = (sent[index] as { at: number }).at - madeOf(index);
      const cause =
        transit[index] !== undefined && (transit[index] as number) > usual + 60
          ? 'played'
          : wait >= 350
            ? 'sent'
            : 'made';
      causes[cause] += 1;
      rows.push(
        `  unit ${String(index)} gap ${Math.round(gap)} ms: ${cause} late (transit ${Math.round(transit[index] as number)} vs usual ${Math.round(usual)}; made ${Math.round((sent[index] as { at: number }).at - madeOf(index))} ms before it went)`,
      );
    }
    end = Math.max(end, heard + (entry.seconds ?? 0) * 1000);
  }
  const store = (seconds: number): string => {
    let next = 0;
    let count = 0;
    let total = 0;
    for (let index = 0; index < n; index += 1) {
      const entry = starts[index] as { at: number; seconds?: number };
      const base = entry.at + LEAD_MS + (index === 0 ? seconds * 1000 : 0);
      // The first sound waits `seconds`; units that arrive meanwhile queue and play back to back.
      const at = index === 0 ? base : Math.max(entry.at + LEAD_MS, next);
      if (index > 0 && at - next > GAP_MS) {
        count += 1;
        total += at - next;
      }
      next = at + (entry.seconds ?? 0) * 1000;
    }
    return `${String(count)} gaps ${String(Math.round(total))} ms`;
  };
  console.log(
    `${path.split('/').pop()}: ${String(n)} units, ${String(rows.length)} gaps (made late ${String(causes.made)}, sent late ${String(causes.sent)}, played late ${String(causes.played)})`,
  );
  for (const row of rows) console.log(row);
  console.log(
    `  store of the first sound held back: 0 s ${store(0)} | 0.5 s ${store(0.5)} | 1 s ${store(1)} | 2 s ${store(2)}`,
  );
}
