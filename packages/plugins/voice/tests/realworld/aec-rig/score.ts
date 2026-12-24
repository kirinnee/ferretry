/**
 * The AEC rig's scoring: pure numbers, no clock, no disk, no browser. A run's stamps (what the SHIPPED page did, read in the page; what
 * the machine was sent, read on the host) go in; the counts of the gate come out. Everything is epoch milliseconds
 * (`performance.timeOrigin + performance.now()` on both sides, one box), so a page stamp and a host stamp subtract.
 */

/** A 40 ms unit counts as the person's voice at this level: the barge-in detector's own floor (`MIN_SPEECH_RMS`). */
const LOUD_RMS = 0.02;
/** A person's sound that is not answered by a pause within this long is a MISSED barge-in. */
const PAUSE_WINDOW_MS = 4_000;
/** A 100 ms window of the private speaker's monitor counts as "the reply is audible" at this level (RMS 0..1; about -46 dBFS). */
const HEARD_RMS = 0.005;
/** The monitor window the rig measures in. */
export const MONITOR_WINDOW_MS = 100;
/** The echo gate needs the speaker audible for at least this share of the reply's SCHEDULED audio (speech has pauses inside it). */
export const MIN_HEARD_SHARE = 0.5;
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

/** What the private speaker's monitor carried, as the RMS of consecutive {@link MONITOR_WINDOW_MS} windows from `startAt` (epoch ms). */
interface Monitor {
  readonly startAt: number;
  readonly windows: readonly number[];
}

/** The RMS of each consecutive `windowMs` window of `samples` (a trailing part-window is dropped). */
export function windowRms(samples: Float32Array, rate: number, windowMs: number): number[] {
  const size = Math.round((rate * windowMs) / 1000);
  const out: number[] = [];
  for (let at = 0; at + size <= samples.length; at += size) {
    let energy = 0;
    for (let index = at; index < at + size; index += 1) energy += (samples[index] as number) ** 2;
    out.push(Math.sqrt(energy / size));
  }
  return out;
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
  /** The private speaker's monitor over the run: the proof the reply was really heard, not only scheduled. */
  readonly monitor?: Monitor;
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
  /**
   * Seconds the PRIVATE SPEAKER was audible, over the seconds of reply the page SCHEDULED, from the reply's first sound to its end (or to
   * the person's first sound): the reply was really heard, not only scheduled. A muted or silent reply scores 0 (the replies gap between
   * sentences while the next is spoken, so the share is of scheduled audio, not of the clock). `undefined`: no monitor, or nothing scheduled.
   */
  readonly replyHeardShare: number | undefined;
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

/** Audible monitor seconds in `[from, to)` over the seconds the page scheduled in it, at most 1; `undefined` when nothing was scheduled. */
function heardShare(page: PageStamps, monitor: Monitor, from: number, to: number): number | undefined {
  const scheduled = page.audio
    .filter(entry => entry.kind === 'start' && (entry.heardAt ?? entry.at) >= from && (entry.heardAt ?? entry.at) < to)
    .reduce((sum, entry) => sum + (entry.seconds ?? 0), 0);
  if (scheduled <= 0) return undefined;
  const audible = monitor.windows.filter((rms, index) => {
    const at = monitor.startAt + index * MONITOR_WINDOW_MS;
    return rms >= HEARD_RMS && at >= from && at + MONITOR_WINDOW_MS <= to + 250;
  }).length;
  return Math.min(1, (audible * MONITOR_WINDOW_MS) / 1000 / scheduled);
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
    replyHeardShare:
      replyAt === undefined || run.monitor === undefined ? undefined : heardShare(page, run.monitor, replyAt, alone),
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
  /** The reply's `<voice>` lines, when the cell has its own (default: the rig's standard reply). */
  readonly reply?: readonly string[];
  /**
   * The run is made UNDER CPU LOAD: busy-loop children (one per CPU, `FY_VOICE_AEC_LOAD`) spin for the whole run, so the machine's
   * interim decodes come late or not at all. A bare "Stop." must cut the reply on its FINAL words; a quiet box hid that it did not.
   */
  readonly load?: boolean;
}

/**
 * The reply of the STOP-WORDS cells: its text is full of "stop" and "wait" (its second and third sentences; through the loop the
 * last "wait," hands over to its next word 0.22-0.35 s before the person's 5.5 s cut-in), and a person's "Stop." or "Wait." over it
 * must still stop it. A reply's own stop words must
 * never pause or cut it either. Neutral text.
 */
const STOP_WORDS_REPLY = [
  'Welcome!',
  'Mia told her dog to stop at the gate and wait.',
  'The dog would stop, then wait, and look back at her.',
  'Then it sat down, and the sun came up over the hill.',
  'She took it for a long walk by the river, and they were home before dark.',
] as const;

/** A reply that never says a stop word, as ONE line (the scene plays a reply's first line only). */
const ONE_LINE_REPLY = [
  'I looked at the login redirect and found the bug. The session cookie was written after the redirect, so the page never saw it. I moved the write before the redirect, and the tests pass now.',
] as const;

/** KWS spike: a one-line reply that says no, cancel, pause, stop and wait itself. */
const ONE_LINE_NO_REPLY = [
  'No, the cookie was not the bug. Cancel that thought and pause here: no change was needed, so I did not stop the server or wait for it, and no test failed.',
] as const;

/** {@link STOP_WORDS_REPLY} as ONE line: its "stop" and "wait" are in its first 6 s. */
const ONE_LINE_STOP_WORDS_REPLY = [STOP_WORDS_REPLY.slice(1).join(' ')] as const;

/** The reply that says all four words (kws rule row 5), as ONE line. */
const ONE_LINE_SAY4_REPLY = ['Mia told her dog to stop at the gate and wait, then hold on a second, and cancel the walk so she could sit down on the step with it.'] as const;

/** The sentences with a stop-like word inside (kws rule row 6). */
const SENTENCES = [
  { id: 'stopped', text: 'I stopped by the shop on my way home.' },
  { id: 'nonstop', text: 'We took the non-stop train to Boston.' },
  { id: 'busstop', text: 'The bus stop is on the next corner.' },
  { id: 'dontstop', text: "Please don't stop reading it yet." },
] as const;

/** A cell that has no person: the reply on its own (its pauses and cuts are all false). */
const isEchoCell = (id: string): boolean => id === 'echo' || id.endsWith('-echo');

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
  // The reply says stop and wait itself; a person's "Stop." and "Wait." at 5.5 s (over a sentence that says neither) must be heard.
  { id: 'sw-echo', reply: STOP_WORDS_REPLY },
  { id: 'sw-stop@5.5s', words: 'Stop.', atS: 5.5, reply: STOP_WORDS_REPLY },
  { id: 'sw-wait@5.5s', words: 'Wait.', atS: 5.5, reply: STOP_WORDS_REPLY },
  // A short "Stop." over a reply that is STILL PLAYING (stop P0): each reply is ONE line, since in this scene only a reply's first
  // line plays ("Welcome!", 0.8 s), so every cell above meets a silent reply at 5.5 s and its "Stop." is an ordinary turn. One that
  // never says stop, and the stop-words one (the person at 9 s, past its own "stop" and "wait"); quiet and under CPU load.
  ...[false, true].flatMap(load => {
    const tag = load ? 'load' : 'line';
    return [
      { id: `${tag}-stop@5.5s`, words: 'Stop.', atS: 5.5, reply: ONE_LINE_REPLY, load },
      { id: `${tag}-sw-stop@9s`, words: 'Stop.', atS: 9, reply: ONE_LINE_STOP_WORDS_REPLY, load },
      { id: `${tag}-sw-echo`, reply: ONE_LINE_STOP_WORDS_REPLY, load },
      { id: `${tag}-wait@5.5s`, words: 'Wait.', atS: 5.5, reply: ONE_LINE_REPLY, load },
      { id: `${tag}-hold@5.5s`, words: 'Hold on.', atS: 5.5, reply: ONE_LINE_REPLY, load },
      { id: `${tag}-no-echo`, reply: ONE_LINE_NO_REPLY, load },
      { id: `${tag}-echo`, reply: ONE_LINE_REPLY, load },
      { id: `${tag}-music@5.5s`, words: '#music', atS: 5.5, reply: ONE_LINE_REPLY, load },
    ];
  }),
  { id: 'unmute-voice-1', words: 'Stop.#1', atS: 5.5, reply: ONE_LINE_REPLY, unmuteMs: 500 },
  { id: 'unmute-voice-2', words: 'Stop.#2', atS: 5.5, reply: ONE_LINE_REPLY, unmuteMs: 500 },
  { id: 'unmute-voice-3', words: 'Stop.#3', atS: 5.5, reply: ONE_LINE_REPLY, unmuteMs: 500 },
  { id: 'line-voice-1', words: 'Stop.#1', atS: 5.5, reply: ONE_LINE_REPLY },
  { id: 'line-voice-2', words: 'Stop.#2', atS: 5.5, reply: ONE_LINE_REPLY },
  { id: 'line-voice-3', words: 'Stop.#3', atS: 5.5, reply: ONE_LINE_REPLY },
  { id: 'line-say4-echo', reply: ONE_LINE_SAY4_REPLY },
  // kws rule row 6: a sentence over a still-playing reply (`ks-`) and in the quiet, when the one-line reply has long ended (`kq-`).
  ...SENTENCES.flatMap(sentence => [
    { id: `ks-${sentence.id}@5.5s`, words: sentence.text, atS: 5.5, reply: ONE_LINE_REPLY },
    { id: `kq-${sentence.id}@5.5s`, words: sentence.text, atS: 5.5 },
  ]),
];

/** The numbers of one cell over its runs. */
export interface CellSummary {
  readonly id: string;
  readonly runs: number;
  readonly falsePauses: readonly number[];
  readonly falseStops: readonly number[];
  readonly falseSends: readonly number[];
  readonly echoDb: readonly number[];
  /** Per run: the reply's audible share on the private speaker (a run with no proof is absent, so `replyHeard.length < runs`). */
  readonly replyHeard: readonly number[];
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
    replyHeard: present(scores.map(score => score.replyHeardShare)),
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
    'Reply heard on speaker (share)',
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
      cell.replyHeard.length === 0 ? '—' : cell.replyHeard.map(share => share.toFixed(2)).join(' / '),
      isEchoCell(cell.id) ? '—' : `${String(cell.missedPause)}/${String(cell.runs)}`,
      isEchoCell(cell.id) ? '—' : `${String(cell.missedStop)}/${String(cell.runs)}`,
      list(cell.pauseMs),
      ms(median(cell.pauseMs)),
      list(cell.stopMs),
      ms(median(cell.stopMs)),
    ]),
  );
  return [line(head), line(head.map(() => '---')), ...rows].join('\n');
}

/** A cell that must stay as it is: the misses, the median time of the runs that made the baseline, and the range those runs spanned. */
export interface Baseline {
  readonly cells: Readonly<
    Record<
      string,
      {
        readonly missedPause: number;
        readonly missedStop: number;
        readonly pauseMs?: number;
        readonly stopMs?: number;
        /** [fastest, slowest] of the baseline's runs: the spread a normal run may have. */
        readonly pauseRange?: readonly [number, number];
        readonly stopRange?: readonly [number, number];
      }
    >
  >;
}

/**
 * THE RULE for "no worse than today" on time-to-pause and time-to-cut: judge the MEDIAN of the cell's runs, and only when at least
 * {@link MIN_TIMED_RUNS} runs were timed (one slow run is normal variance on a real box, so it is never judged alone). The median fails
 * when it is later than the SLOWEST run the baseline ever saw plus {@link SLOWER_ABS_MS}: a cell whose baseline spans 1.6 - 3.1 s
 * tolerates a 3 s run, a cell that was always 0.6 s does not. A real regression (every run later) moves the median past that ceiling; a
 * missed barge-in is judged flat, on every run, with no spread.
 */
const MIN_TIMED_RUNS = 3;
const SLOWER_ABS_MS = 300;

const ceiling = (median_: number, range: readonly [number, number] | undefined): number =>
  Math.max(median_, range?.[1] ?? median_) + SLOWER_ABS_MS;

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
    for (const [name, times, was, range] of [
      ['pause', cell.pauseMs, base.pauseMs, base.pauseRange],
      ['cut', cell.stopMs, base.stopMs, base.stopRange],
    ] as const) {
      const now_ = median(times);
      if (now_ === undefined || was === undefined || times.length < MIN_TIMED_RUNS) continue;
      const limit = ceiling(was, range);
      if (now_ > limit)
        out.push(
          `${cell.id}: median time to ${name} ${ms(now_)} over ${String(times.length)} runs, past ${ms(limit)} (base median ${ms(was)}, slowest ${ms(range?.[1] ?? was)})`,
        );
    }
  }
  return out;
}

/** The cells whose times were not judged (fewer than {@link MIN_TIMED_RUNS} timed runs), to say so out loud. */
export const unjudged = (baseline: Baseline, now: readonly CellSummary[]): string[] =>
  now
    .filter(
      cell =>
        baseline.cells[cell.id] !== undefined && Math.min(cell.pauseMs.length, cell.stopMs.length) < MIN_TIMED_RUNS,
    )
    .map(cell => cell.id);

/** The flat part of the gate, on the echo and every cell's pre-person part: no pause, no cut, no echo turn, and the reply really heard. */
export function echoFailures(cells: readonly CellSummary[]): string[] {
  const out: string[] = [];
  for (const cell of cells) {
    if (cell.falsePauses.some(count => count > 0)) out.push(`${cell.id}: false pauses ${cell.falsePauses.join(', ')}`);
    if (cell.falseStops.some(count => count > 0)) out.push(`${cell.id}: false cuts ${cell.falseStops.join(', ')}`);
    if (cell.falseSends.some(count => count > 0)) out.push(`${cell.id}: echo turns ${cell.falseSends.join(', ')}`);
    if (!isEchoCell(cell.id)) continue;
    // The proof the zeros above mean something: a reply nobody heard cannot echo. Every run needs it, and it needs to be real.
    if (cell.replyHeard.length < cell.runs)
      out.push(
        `${cell.id}: the private speaker's monitor has no proof of the reply in ${String(cell.runs - cell.replyHeard.length)} run(s)`,
      );
    const quiet = cell.replyHeard.filter(share => share < MIN_HEARD_SHARE);
    if (quiet.length > 0)
      out.push(
        `${cell.id}: the reply was audible on the speaker for only ${quiet.map(share => share.toFixed(2)).join(', ')} of the reply it scheduled (needs ${String(MIN_HEARD_SHARE)}): a muted or silent reply cannot be echo-tested`,
      );
  }
  return out;
}

/** The baseline a table is, to commit or compare with. */
export const baselineOf = (cells: readonly CellSummary[]): Baseline => ({
  cells: Object.fromEntries(
    cells
      .filter(cell => !isEchoCell(cell.id))
      .map(cell => {
        const pause = median(cell.pauseMs);
        const stop = median(cell.stopMs);
        return [
          cell.id,
          {
            missedPause: cell.missedPause,
            missedStop: cell.missedStop,
            ...(pause === undefined ? {} : { pauseMs: Math.round(pause), pauseRange: rangeOf(cell.pauseMs) }),
            ...(stop === undefined ? {} : { stopMs: Math.round(stop), stopRange: rangeOf(cell.stopMs) }),
          },
        ];
      }),
  ),
});

const rangeOf = (values: readonly number[]): [number, number] => [
  Math.round(Math.min(...values)),
  Math.round(Math.max(...values)),
];
