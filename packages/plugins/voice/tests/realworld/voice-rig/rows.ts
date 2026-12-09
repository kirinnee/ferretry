/**
 * From what one session recorded to the numbers of rows voice-1…voice-5. PURE: no clock, no disk, no browser, so the
 * arithmetic is checked on made-up captures by `bun run.ts --self-check`.
 *
 * "WHEN WAS THE LAST WORD SAID" is read from the units the phone SENT (their level), never from the clip's length: speech
 * is the units at or above {@link LOUD_RMS}, an utterance ends at a 1 s quiet gap, and the last word of an utterance is the
 * send time of its last loud unit. That is when the last word LEFT THE PHONE, so the mic's own capture buffering (tens of
 * ms, G) is not in the row. Every row says which two stamps it subtracts.
 */
import { LOUD_RMS } from './clip.ts';
import type { LoopReading } from './loop-meter.ts';
import type { HostStamps } from './world.ts';
import type { RigLog } from './scene.tsx';

/** A quiet stretch this long ends an utterance. */
const GAP_MS = 1_000;

export interface Utterance {
  readonly startAt: number;
  readonly endAt: number;
}

/** The utterances in the phone's uplink: runs of loud units apart by less than {@link GAP_MS}. */
export function utterancesOf(uplink: readonly { at: number; rms: number }[]): readonly Utterance[] {
  const out: { startAt: number; endAt: number }[] = [];
  for (const unit of uplink) {
    if (unit.rms < LOUD_RMS) continue;
    const last = out.at(-1);
    if (last !== undefined && unit.at - last.endAt < GAP_MS) last.endAt = unit.at;
    else out.push({ startAt: unit.at, endAt: unit.at });
  }
  return out;
}

export type Value = number | { readonly why: string };

export interface Counters {
  readonly at: number;
  readonly up: number;
  readonly down: number;
  readonly upWritten: number;
  readonly downWritten: number;
}

export interface Capture {
  readonly page: RigLog;
  readonly host: HostStamps;
  /** Stream-link counters at two moments of steady state (start of window, end of window). */
  readonly window: readonly [Counters, Counters];
  readonly loop: LoopReading;
}

export interface RunRows {
  readonly 'voice-1': Value;
  readonly 'voice-2': Value;
  readonly 'voice-3': Value;
  readonly 'voice-4': Value;
  /** Wire bytes per hour on the stream link, delivered (written) and offered, up and down. */
  readonly 'voice-5': {
    readonly up: Value;
    readonly down: Value;
    readonly offeredUp: Value;
    readonly offeredDown: Value;
  };
  /** The steps inside rows 2 and 3, for the README's breakdown. */
  readonly steps: Readonly<Record<string, Value>>;
  /** When (seconds into the run) the loop went to the phone's own engine, or the machine stream ended; undefined if neither. */
  readonly handoffAtS: number | undefined;
}

const why = (reason: string): { why: string } => ({ why: reason });

/** What happened to the stream: a handoff to the phone's engine, or the socket closing, as seconds after the first unit. */
function endOfMachineStream(capture: Capture): { at: number; how: string } | undefined {
  const t0 = capture.page.uplink[0]?.at;
  const handoff = capture.page.store.find(entry => entry.engine === 'phone' || (entry.banner !== null && entry.active));
  if (handoff !== undefined)
    return { at: handoff.at, how: `handed to the phone's engine: ${handoff.banner ?? 'no banner'}` };
  const closed = capture.page.closed.find(entry => t0 === undefined || entry.at > t0);
  return closed === undefined
    ? undefined
    : { at: closed.at, how: `stream closed (${String(closed.code)} ${closed.reason})` };
}

export function deriveRows(capture: Capture, runSeconds: number): RunRows {
  const { page, host } = capture;
  const t0 = page.uplink[0]?.at;
  const talk = utterancesOf(page.uplink);
  const first = talk[0];
  const second = talk[1];
  const ended = endOfMachineStream(capture);
  const endedS = ended === undefined || t0 === undefined ? undefined : (ended.at - t0) / 1000;
  // The stand-in detector's edge (scene.tsx): whether the page ever saw the link go `saver`, which is what lets the panel hand off.
  const saver = page.link.find(edge => edge.mode === 'saver');
  const linkNote =
    saver === undefined || t0 === undefined
      ? 'link mode never reached saver'
      : `link mode went saver at +${((saver.at - t0) / 1000).toFixed(1)}s`;
  const gone = (what: string): { why: string } =>
    why(
      ended === undefined
        ? `${what}; ${linkNote}`
        : `${what}; ${ended.how} at +${(endedS ?? 0).toFixed(1)}s; ${linkNote}`,
    );
  const steps: Record<string, Value> = {};

  // voice-1: last word left the phone → the ferret was sent the message (the recorder's receive time).
  const utterance = host.sent.find(item => item.sendId.endsWith(':1'));
  const voice1: Value =
    first === undefined
      ? why('no speech reached the uplink')
      : utterance === undefined
        ? gone('no message was sent')
        : utterance.at - first.endAt;

  // voice-2: last word → the first snapshot with state `working` after it reaches the phone.
  const working =
    first === undefined ? undefined : page.frames.find(frame => frame.state === 'working' && frame.at > first.endAt);
  const voice2: Value =
    first === undefined
      ? why('no speech reached the uplink')
      : working === undefined
        ? gone('no working snapshot')
        : working.at - first.endAt;
  if (first !== undefined) {
    const out = host.workingOutAt.find(at => at > first.endAt);
    steps['voice-2 host: last word → working snapshot leaves the machine'] =
      out === undefined ? why('none') : out - first.endAt;
    steps['voice-2 link: working snapshot leaves the machine → reaches the phone'] =
      out === undefined || working === undefined ? why('none') : working.at - out;
  }

  // voice-3: the agent writes the first `<voice>` row → the first non-zero reply sample reaches the phone.
  const wrote = host.agentWroteAt;
  const sound =
    wrote === undefined ? undefined : page.frames.find(frame => frame.at > wrote && frame.firstNonZero >= 0);
  const voice3: Value =
    wrote === undefined
      ? why('the fake agent never wrote')
      : sound === undefined
        ? gone('no reply sound reached the phone')
        : sound.at - wrote;
  if (wrote !== undefined) {
    const poll = page.polls.find(item => item.doneAt > wrote && item.lines > 0);
    const speak = host.speakFrameAt.find(at => at > wrote);
    const out = host.replyAudioOutAt.find(at => at > wrote);
    const play = page.audio.find(item => item.kind === 'start' && item.at > wrote);
    steps['voice-3 poll: row written → the phone read it'] = poll === undefined ? why('none') : poll.doneAt - wrote;
    steps['voice-3 uplink: row written → speak frame at the machine'] =
      speak === undefined ? why('none') : speak - wrote;
    steps['voice-3 machine: row written → first reply sound leaves the machine'] =
      out === undefined ? why('none') : out - wrote;
    steps['voice-3 phone: row written → first reply sound scheduled to be heard'] =
      play?.heardAt === undefined ? why('none') : play.heardAt - wrote;
  }

  // voice-4: speech starts over the playing reply → the phone's playback is told to stop.
  let voice4: Value = why('no second utterance reached the uplink');
  if (second !== undefined) {
    const starts = page.audio.filter(item => item.kind === 'start' && item.at < second.startAt);
    const playingUntil = Math.max(0, ...starts.map(item => (item.heardAt ?? item.at) + (item.seconds ?? 0) * 1000));
    const stop = page.audio.find(item => item.kind === 'stop' && item.at >= second.startAt);
    if (starts.length === 0 || playingUntil < second.startAt)
      voice4 = why('no reply was playing when the speech began (barge-in not exercised)');
    else voice4 = stop === undefined ? why('playback never stopped') : stop.at - second.startAt;
  }

  const [from, to] = capture.window;
  const seconds = (to.at - from.at) / 1000;
  const perHour = (bytes: number): Value => (seconds <= 0 ? why('empty window') : (bytes / seconds) * 3600);
  void runSeconds;
  return {
    'voice-1': voice1,
    'voice-2': voice2,
    'voice-3': voice3,
    'voice-4': voice4,
    'voice-5': {
      up: perHour(to.upWritten - from.upWritten),
      down: perHour(to.downWritten - from.downWritten),
      offeredUp: perHour(to.up - from.up),
      offeredDown: perHour(to.down - from.down),
    },
    steps,
    handoffAtS: endedS,
  };
}
