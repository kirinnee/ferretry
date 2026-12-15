/**
 * The AEC rig's scoring: pure numbers, no clock, no disk, no browser. A run's stamps (what the SHIPPED page did, read in the page; what
 * the machine was sent, read on the host) go in; the counts of the gate come out. Everything is epoch milliseconds
 * (`performance.timeOrigin + performance.now()` on both sides, one box), so a page stamp and a host stamp subtract.
 */

/** A 40 ms unit counts as the person's voice at this level: the barge-in detector's own floor (`MIN_SPEECH_RMS`). */
const LOUD_RMS = 0.02;
/** A person's sound that is not answered by a pause within this long is a MISSED barge-in. */
const PAUSE_WINDOW_MS = 4_000;
/** A reply that is not cut within this long of the person's first sound was not stopped by them. */
const STOP_WINDOW_MS = 6_000;

/** What the probe in the page recorded about the OUTPUT context (the one the reply plays on): `suspend()` is the player's pause. */
interface OutputEdge {
  readonly kind: 'suspend' | 'resume';
  readonly at: number;
}

/** What the voice rig's recorder (`voice-rig/scene.tsx`) recorded; only the fields the gate reads. */
export interface PageStamps {
  /** Every unit the phone sent up: when it left, and how loud it was after the page's own canceller and Opus (RMS 0..1). */
  readonly uplink: readonly { readonly at: number; readonly rms: number }[];
  /** `AudioBufferSourceNode.start`: when each piece of the reply is scheduled to be heard. */
  readonly audio: readonly {
    readonly kind: 'start' | 'stop';
    readonly at: number;
    readonly heardAt?: number;
    readonly seconds?: number;
  }[];
  readonly output: readonly OutputEdge[];
  /** Each time the page told the machine the PERSON stopped the reply (a `hush` frame that carries a `cut`). */
  readonly cuts: readonly { readonly at: number }[];
}

/** Where the person's voice comes in: their first sound, as the loop carries it. */
interface Person {
  /** Epoch ms of the first sound of the person's clip at the speaker sink (the nominal onset: process start + the clip's own lead). */
  readonly nominalAt: number;
}

export interface RunInput {
  readonly page: PageStamps;
  /** Messages the machine sent the ferret during the run, with when: words it took for the person's turn. */
  readonly sent: readonly { readonly at: number }[];
  readonly person?: Person;
  /** When the run's scoring window ends (the reply's end or the run's end). */
  readonly endAt: number;
}

export interface RunScore {
  /** When the reply's first sound was heard (epoch ms), or `undefined` if it never played. */
  readonly replyAt: number | undefined;
  /** Pauses (output `suspend()` calls) the echo or noise caused: before the person's first sound, or all of them with no person. */
  readonly falsePauses: number;
  /** Cuts of the reply (the page telling the machine the person stopped it) before the person's first sound, or all of them with no person. */
  readonly falseStops: number;
  /** Messages the machine sent the ferret on the reply's own words (before the person's first sound): echo turns. */
  readonly falseSends: number;
  /** Mean level of what the phone sent up while the reply played (and before the person spoke), dBFS. */
  readonly echoDb: number | undefined;
  /** The same over the reply's first 3 s (the canceller has not settled). */
  readonly echoFirst3sDb: number | undefined;
  /** Units the page sent up above {@link LOUD_RMS} while the reply played and before the person spoke. */
  readonly loudUnits: number;
  /** ms from the person's first sound to the first pause, to the reply's cut, to their first loud unit; `undefined` = none came. */
  readonly pauseMs: number | undefined;
  readonly stopMs: number | undefined;
  readonly heardMs: number | undefined;
  /** The person spoke and no pause came inside {@link PAUSE_WINDOW_MS}; or no cut inside {@link STOP_WINDOW_MS}. `undefined`: no person. */
  readonly missedPause: boolean | undefined;
  readonly missedStop: boolean | undefined;
}

const db = (rms: number): number => (rms > 0 ? 20 * Math.log10(rms) : -120);

/** The mean level (dBFS) of units in `[from, to)`; `undefined` for none. */
function levelDb(
  uplink: readonly { readonly at: number; readonly rms: number }[],
  from: number,
  to: number,
): number | undefined {
  const inside = uplink.filter(unit => unit.at >= from && unit.at < to);
  if (inside.length === 0) return undefined;
  return db(Math.sqrt(inside.reduce((sum, unit) => sum + unit.rms ** 2, 0) / inside.length));
}

export function scoreRun(run: RunInput): RunScore {
  const { page } = run;
  const first = page.audio.find(entry => entry.kind === 'start');
  const replyAt = first === undefined ? undefined : (first.heardAt ?? first.at);
  const onset = run.person?.nominalAt;
  /** Everything before the person's first sound is the reply on its own: what the echo did. */
  const alone = onset ?? run.endAt;
  const during = (at: number): boolean => replyAt !== undefined && at >= replyAt && at < alone;
  const pauses = page.output.filter(edge => edge.kind === 'suspend');
  const stops = page.cuts;
  const echo = replyAt === undefined ? [] : page.uplink.filter(unit => during(unit.at));
  const after = (at: number, window: number): number | undefined =>
    onset === undefined ? undefined : at >= onset && at - onset <= window ? at - onset : undefined;
  const pauseMs =
    onset === undefined ? undefined : pauses.map(edge => after(edge.at, PAUSE_WINDOW_MS)).find(ms => ms !== undefined);
  const stopMs =
    onset === undefined ? undefined : stops.map(entry => after(entry.at, STOP_WINDOW_MS)).find(ms => ms !== undefined);
  const heard =
    onset === undefined
      ? undefined
      : page.uplink.find(unit => unit.at >= onset && unit.rms >= LOUD_RMS && unit.at - onset <= STOP_WINDOW_MS);
  return {
    replyAt,
    falsePauses: pauses.filter(edge => during(edge.at)).length,
    falseStops: stops.filter(entry => during(entry.at)).length,
    falseSends: replyAt === undefined ? 0 : run.sent.filter(message => during(message.at)).length,
    echoDb: replyAt === undefined ? undefined : levelDb(page.uplink, replyAt, alone),
    echoFirst3sDb: replyAt === undefined ? undefined : levelDb(page.uplink, replyAt, Math.min(alone, replyAt + 3_000)),
    loudUnits: echo.filter(unit => unit.rms >= LOUD_RMS).length,
    pauseMs,
    stopMs,
    heardMs: heard === undefined || onset === undefined ? undefined : heard.at - onset,
    missedPause: onset === undefined ? undefined : pauseMs === undefined,
    missedStop: onset === undefined ? undefined : stopMs === undefined,
  };
}

/** One cell of the matrix: the reply on its own, or a person saying `words` at `atS` seconds into the reply. */
export interface Cell {
  readonly id: string;
  readonly words?: string;
  /** Seconds after the reply's first sound that the person's first sound arrives. */
  readonly atS?: number;
}

/** The person's lines: two stop words and one interrupt of several words, none of them a word the reply says. */
const PEOPLE = [
  { name: 'stop', text: 'Stop.' },
  { name: 'wait', text: 'Wait.' },
  { name: 'multi', text: 'Mario, use staging.' },
] as const;

/** Early is before the browser's canceller has settled; late is well into the reply. */
const CUT_INS_S = [1, 5.5] as const;

const cellId = (name: string, atS: number): string => `${name}@${String(atS)}s`;

export const CELLS: readonly Cell[] = [
  { id: 'echo' },
  ...PEOPLE.flatMap(person => CUT_INS_S.map(atS => ({ id: cellId(person.name, atS), words: person.text, atS }))),
];

/** The numbers of one cell over its runs. */
export interface CellSummary {
  readonly id: string;
  readonly runs: number;
  readonly falsePauses: readonly number[];
  readonly falseStops: readonly number[];
  readonly falseSends: readonly number[];
  readonly echoDb: readonly number[];
  readonly missedPause: number;
  readonly missedStop: number;
  readonly pauseMs: readonly number[];
  readonly stopMs: readonly number[];
}

const present = (values: readonly (number | undefined)[]): number[] =>
  values.filter((value): value is number => value !== undefined);

export function summarizeCell(id: string, scores: readonly RunScore[]): CellSummary {
  return {
    id,
    runs: scores.length,
    falsePauses: scores.map(score => score.falsePauses),
    falseStops: scores.map(score => score.falseStops),
    falseSends: scores.map(score => score.falseSends),
    echoDb: present(scores.map(score => score.echoDb)),
    missedPause: scores.filter(score => score.missedPause === true).length,
    missedStop: scores.filter(score => score.missedStop === true).length,
    pauseMs: present(scores.map(score => score.pauseMs)),
    stopMs: present(scores.map(score => score.stopMs)),
  };
}

const median = (values: readonly number[]): number | undefined => {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);
const ms = (value: number | undefined): string => (value === undefined ? '—' : `${String(Math.round(value))} ms`);
const list = (values: readonly number[]): string =>
  values.length === 0 ? '—' : values.map(v => String(Math.round(v))).join(' / ');

/** The summary table (GitHub markdown): one row per cell. */
export function renderTable(cells: readonly CellSummary[]): string {
  const head = [
    'Cell',
    'Runs',
    'False pauses (per run)',
    'False cuts',
    'Echo turns sent',
    'Echo (dBFS)',
    'Missed (no pause)',
    'Missed (no cut)',
    'Time to pause (per run)',
    'Median pause',
    'Time to cut (per run)',
    'Median cut',
  ];
  const line = (row: readonly string[]): string => `| ${row.join(' | ')} |`;
  const rows = cells.map(cell =>
    line([
      cell.id,
      String(cell.runs),
      `${String(sum(cell.falsePauses))} (${cell.falsePauses.join(', ')})`,
      String(sum(cell.falseStops)),
      String(sum(cell.falseSends)),
      cell.echoDb.length === 0 ? '—' : (sum(cell.echoDb) / cell.echoDb.length).toFixed(1),
      cell.id === 'echo' ? '—' : `${String(cell.missedPause)}/${String(cell.runs)}`,
      cell.id === 'echo' ? '—' : `${String(cell.missedStop)}/${String(cell.runs)}`,
      list(cell.pauseMs),
      ms(median(cell.pauseMs)),
      list(cell.stopMs),
      ms(median(cell.stopMs)),
    ]),
  );
  return [line(head), line(head.map(() => '---')), ...rows].join('\n');
}

/** A cell that must stay as it is, with the margin a worse run may have. */
export interface Baseline {
  readonly cells: Readonly<
    Record<
      string,
      { readonly missedPause: number; readonly missedStop: number; readonly pauseMs?: number; readonly stopMs?: number }
    >
  >;
}

/** "No worse than today": a missed barge-in or a time-to-pause past base's, beyond this share and this many ms of noise. */
const SLOWER_SHARE = 0.5;
const SLOWER_ABS_MS = 300;

/** What is worse than the baseline, in words (empty: nothing is). Echo cells never appear: the gate for them is a flat zero. */
export function worseThan(baseline: Baseline, now: readonly CellSummary[]): string[] {
  const out: string[] = [];
  for (const cell of now) {
    const base = baseline.cells[cell.id];
    if (base === undefined) continue;
    if (cell.missedPause > base.missedPause)
      out.push(`${cell.id}: ${String(cell.missedPause)} missed (no pause), base ${String(base.missedPause)}`);
    if (cell.missedStop > base.missedStop)
      out.push(`${cell.id}: ${String(cell.missedStop)} missed (no cut), base ${String(base.missedStop)}`);
    for (const [name, now_, was] of [
      ['pause', median(cell.pauseMs), base.pauseMs],
      ['cut', median(cell.stopMs), base.stopMs],
    ] as const)
      if (now_ !== undefined && was !== undefined && now_ > was * (1 + SLOWER_SHARE) + SLOWER_ABS_MS)
        out.push(`${cell.id}: median time to ${name} ${ms(now_)}, base ${ms(was)}`);
  }
  return out;
}

/** The baseline a table is, to commit or compare with. */
export const baselineOf = (cells: readonly CellSummary[]): Baseline => ({
  cells: Object.fromEntries(
    cells
      .filter(cell => cell.id !== 'echo')
      .map(cell => [
        cell.id,
        {
          missedPause: cell.missedPause,
          missedStop: cell.missedStop,
          ...(median(cell.pauseMs) === undefined ? {} : { pauseMs: Math.round(median(cell.pauseMs) as number) }),
          ...(median(cell.stopMs) === undefined ? {} : { stopMs: Math.round(median(cell.stopMs) as number) }),
        },
      ]),
  ),
});
