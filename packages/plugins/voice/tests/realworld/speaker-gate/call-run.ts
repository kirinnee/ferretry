/**
 * THE STREAM TIER: one scripted call, streamed in real time through the daemon's REAL `VoiceStream` (real speech engine, real
 * Opus at the phone's class, real turn-end rule, and whatever speaker embedder the stream is given), the way a phone sends
 * it: 40 ms units. No browser. It records what the machine did with every turn (the `last` outcome and drop code, the
 * early/final speaker verdict, the lock state, the asks) and when, so `score.ts` can compare it with what the scenario
 * says really happened. The audio is the scenario's rendered track, so the ground truth is exact.
 */
import type { SocketDownstream } from '@ferretry/kernel/contract';
import {
  type ReplySpeakerApi,
  UNIT_SAMPLES,
  decodeDownlinkUnit,
  encodeSpeakFrame,
  encodeUplinkUnit,
} from '../../../contract/index.ts';
import { type SpeakerAnswer, type SpeakerLevel } from '../../../contract/speaker.ts';
import { encodeSpeakerFrame } from '../../../contract/speaker-frame.ts';
import { VoiceStream, type StreamParts } from '../../../daemon/lib/stream/session.ts';
import { openRealCodec, realCodecs } from '../../support/daemon/stream-codec.ts';
import { type Engines, newNonce, realClock } from '../voice-rig/world.ts';
import { RATE } from './mix.ts';
import type { Scenario } from './scenario.ts';
import { type Ask, Tracker, type TurnRecord } from './track.ts';

export type { TurnRecord };
type LinkClassName = 'a' | 'clean';

/** What the person does about the machine's question, decided when it is raised. */
export type AnswerPolicy = (ask: {
  readonly id: number;
  readonly atS: number;
}) => { readonly answer: SpeakerAnswer; readonly afterS: number } | undefined;

/**
 * The machine's reply voice playing during a call (the reply cell): the lines the page asks it to speak and when (seconds into the call).
 * The phone is simulated as the product's page is: it plays the sound it gets in real time and marks every uplink unit it captures while
 * that sound plays as `heard` (the stream declared `timeline`). The microphone track carries no echo of it (a perfect echo canceller):
 * the real-sound tier owns the echo.
 */
export interface ReplyPlan {
  readonly engine: ReplySpeakerApi;
  readonly lines: readonly { readonly atS: number; readonly id: number; readonly text: string }[];
}

export interface CallOptions {
  readonly engines: Pick<Engines, 'speech'>;
  /** The machine's reply voice speaking during the call (the reply cell); none: nothing is ever played. */
  readonly reply?: ReplyPlan;
  readonly scenario: Scenario;
  /** The `speaker` field of the start record; `undefined` sends none (an older page). */
  readonly lock: 'on' | 'off' | undefined;
  /** THROWAWAY (row R): the lock level the start record asks for (`speakerLevel`); none: the stream's default, the Normal bars. */
  readonly level?: SpeakerLevel;
  /** Extra constructor parts for the stream (the speaker embedder). */
  readonly parts?: Partial<StreamParts>;
  readonly linkClass?: LinkClassName;
  /** Seconds of silence after the track, so the last turn can finish. */
  readonly tailS?: number;
  readonly answer?: AnswerPolicy;
  readonly label: string;
  readonly log?: (line: string) => void;
}

export interface CallResult {
  readonly label: string;
  readonly scenario: Scenario;
  /** Wall-clock epoch ms of the first unit's nominal time (the scenario's second 0). */
  readonly startAt: number;
  readonly turns: readonly TurnRecord[];
  readonly sent: readonly { at: number; message: string; sendId: string }[];
  /** The lock state with the unit it was first seen in. */
  readonly lockTimeline: Tracker['lockTimeline'];
  readonly asks: readonly Ask[];
  /** The wall time (epoch ms) a unit left the phone, when that is known better than `startAt + 40 ms x unit` (the rig tier). */
  readonly unitWall?: (unit: number) => number;
  /** Every snapshot's error code, if the stream refused something. */
  readonly errors: readonly string[];
  readonly snapshots: number;
  readonly recent: readonly string[];
  /** The machine's own line for each turn it judged, by turn number (best window score, windows, other windows, stage 2). */
  /** The loudness of each 40 ms unit the phone sent up, when the tier measures it (the rig: after the browser's own processing). */
  readonly uplinkRms?: readonly number[];
  /** The audio the phone sent up, decoded (the rig: after the browser's own processing), when the tier keeps it. */
  readonly uplinkPcm?: Float32Array;
  readonly judged: Readonly<Record<number, Readonly<Record<string, string | number | boolean>>>>;
  /** When the phone was playing the machine's reply, as runs of seconds into the call (the reply cell). */
  readonly replyRuns?: readonly { readonly fromS: number; readonly toS: number }[];
  /** THROWAWAY (row R): what the stream logged when its lock began (the bars it judges with). */
  readonly beganWith?: Readonly<Record<string, string | number | boolean>>;
}

export const UNIT_MS = (UNIT_SAMPLES / RATE) * 1000;
const now = (): number => performance.timeOrigin + performance.now();

export async function runCall(options: CallOptions): Promise<CallResult> {
  const linkClass = options.linkClass ?? 'a';
  const log = options.log ?? (() => undefined);
  const judged: Record<number, Record<string, string | number | boolean>> = {};
  const tracker = new Tracker();
  const sent: { at: number; message: string; sendId: string }[] = [];
  let unitNow = 0;
  const pendingAnswers: { id: number; answer: SpeakerAnswer; atUnit: number }[] = [];
  // The reply as the phone plays it: sound arriving is queued behind what is already playing, at 40 ms a packet.
  const replyRuns: { fromS: number; toS: number }[] = [];
  let playUntil = 0;
  let callStart = 0;
  let beganWith: Readonly<Record<string, string | number | boolean>> | undefined;

  const downstream: SocketDownstream = {
    send: frame => {
      const bytes = frame as Uint8Array;
      const { snapshot, packets } = decodeDownlinkUnit(linkClass, bytes);
      if (packets.length > 0) {
        const at = now();
        if (at >= playUntil) replyRuns.push({ fromS: (at - callStart) / 1000, toS: (at - callStart) / 1000 });
        playUntil = Math.max(playUntil, at) + packets.length * UNIT_MS;
        (replyRuns.at(-1) as { toS: number }).toS = (playUntil - callStart) / 1000;
      }
      const raised = tracker.onSnapshot(snapshot, unitNow, now());
      if (raised !== undefined) {
        const decision = options.answer?.({ id: raised.id, atS: (unitNow * UNIT_MS) / 1000 });
        if (decision !== undefined)
          pendingAnswers.push({
            id: raised.id,
            answer: decision.answer,
            atUnit: unitNow + Math.round((decision.afterS * 1000) / UNIT_MS),
          });
      }
      return bytes.byteLength;
    },
    close: () => undefined,
    bufferedBytes: () => 0,
  };

  const stream = new VoiceStream({
    engine: options.engines.speech,
    clock: realClock as never,
    codecs: realCodecs(),
    downstream,
    ...(options.reply === undefined ? {} : { reply: options.reply.engine }),
    streamId: `gate-${options.label}`.slice(0, 60),
    nonce: newNonce,
    send: async (_ferret, message, sendId) => {
      sent.push({ at: now(), message, sendId });
      return { ok: true };
    },
    mayChat: () => true,
    resolveFerret: async reference => reference,
    recordSent: () => undefined,
    claimFerret: () => () => undefined,
    onEnd: () => undefined,
    log: {
      info: (message: string, fields?: Record<string, string | number | boolean>) => {
        // What the machine logged for each turn it judged (counts and codes): the best window score, how many windows, stage 2's score.
        if (message === 'voice.stream.speaker' && typeof fields?.turn === 'number') judged[fields.turn] = fields;
        // THROWAWAY (row R): the bars the lock of this stream began with.
        if (message === 'voice.stream.speaker' && fields?.began === true) beganWith = fields;
      },
    },
    ...options.parts,
  } as StreamParts);
  await stream.open();
  stream.fromClient(
    JSON.stringify({
      t: 'start',
      v: 2,
      codec: 'opus',
      class: linkClass,
      purpose: 'chat',
      ferretId: 'gate-ferret',
      timeline: 1,
      ...(options.lock === undefined ? {} : { speaker: options.lock }),
      ...(options.level === undefined ? {} : { speakerLevel: options.level }),
      ...(options.reply === undefined ? {} : { reply: 'machine' }),
    }),
  );

  const phone = openRealCodec(linkClass);
  const track = options.scenario.track;
  const total = track.length + Math.round((options.tailS ?? 6) * RATE);
  const startAt = now();
  callStart = startAt;
  const lines = [...(options.reply?.lines ?? [])].sort((a, b) => a.atS - b.atS);
  for (let at = 0, unit = 0; at < total; at += UNIT_SAMPLES, unit += 1) {
    unitNow = unit;
    const pcm = new Int16Array(UNIT_SAMPLES);
    for (let index = 0; index < UNIT_SAMPLES; index += 1) {
      const sample = at + index < track.length ? (track[at + index] as number) : 0;
      pcm[index] = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
    }
    while (lines.length > 0 && (lines[0] as (typeof lines)[number]).atS * 1000 <= unit * UNIT_MS) {
      const line = lines.shift() as (typeof lines)[number];
      stream.fromClient(encodeSpeakFrame({ t: 'speak', id: line.id, text: line.text }));
    }
    stream.fromClient(
      encodeUplinkUnit(linkClass, {
        packet: phone.encode(pcm),
        control: 'none',
        echo: tracker.lastNonce,
        ...(now() < playUntil ? { heard: true } : {}),
      }),
    );
    for (const due of pendingAnswers.splice(0)) {
      if (due.atUnit > unit) {
        pendingAnswers.push(due);
        continue;
      }
      stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: due.id, answer: due.answer }));
      tracker.answered(due.id, due.answer, unit);
      log(
        `${options.label}: answered ask ${String(due.id)} with ${due.answer} at ${((unit * UNIT_MS) / 1000).toFixed(1)} s`,
      );
    }
    const wait = startAt + (unit + 1) * UNIT_MS - now();
    if (wait > 0) await Bun.sleep(wait);
  }
  await Bun.sleep(1_500);
  stream.close();
  return {
    label: options.label,
    scenario: options.scenario,
    startAt,
    turns: tracker.result(),
    sent,
    lockTimeline: tracker.lockTimeline,
    asks: tracker.asks,
    errors: tracker.errors,
    snapshots: tracker.snapshots,
    recent: tracker.recent,
    judged,
    ...(options.reply === undefined ? {} : { replyRuns }),
    ...(beganWith === undefined ? {} : { beganWith }),
  };
}
