/**
 * Reads a stream's snapshots into what the gate scores: each turn's begin unit, verdicts and outcome, the lock's states and the
 * asks. Shared by the stream tier (`call-run.ts`, which feeds units itself) and the rig tier (`rig-run.ts`, where a page does).
 */
import type { StreamSnapshot } from '../../../contract/index.ts';
import type { SpeakerAnswer, SpeakerLockState, SpeakerVerdict } from '../../../contract/speaker.ts';

/** One turn as the machine reported it. */
export interface TurnRecord {
  readonly turn: number;
  /** The uplink unit speech began in (40 ms units from the stream's start), when the machine said. */
  beganUnit?: number;
  /** The first and last verdict seen while the turn was open / after. */
  earlyVerdict?: SpeakerVerdict;
  finalVerdict?: SpeakerVerdict;
  /** The unit being sent when the outcome showed up, and the wall time. */
  outcomeUnit?: number;
  outcomeAt?: number;
  outcome?: 'sent' | 'heard' | 'dropped' | 'cancelled' | 'failed';
  code?: string;
  sendId?: string;
  /** When (epoch ms) the first live words of this turn reached the phone, and the words as far as they came. */
  wordsAt?: number;
  words?: string;
  /** Every verdict the snapshots showed while the turn was open, in order (consecutive repeats once). */
  verdicts?: SpeakerVerdict[];
  /** Every words piece of this turn the phone got, with the wall time (epoch ms) and the text as far as it had come. */
  wordLog?: { at: number; text: string }[];
}

export interface Ask {
  readonly id: number;
  readonly unit: number;
  readonly at: number;
  answered?: SpeakerAnswer;
  answeredUnit?: number;
}

export class Tracker {
  private readonly turns = new Map<number, TurnRecord>();
  readonly lockTimeline: { unit: number; lock: SpeakerLockState; at: number }[] = [];
  readonly asks: Ask[] = [];
  readonly errors: string[] = [];
  snapshots = 0;
  /** The newest snapshots, as a line each (state, turn, lock, verdict, ask, last): for reading what a stream was doing when a call went wrong. */
  readonly recent: string[] = [];
  lastNonce: string | undefined;

  private turnOf(n: number): TurnRecord {
    let record = this.turns.get(n);
    if (record === undefined) {
      record = { turn: n };
      this.turns.set(n, record);
    }
    return record;
  }

  /** `unit`: the uplink units the machine had received when this snapshot left; `at`: epoch ms. Returns a question this snapshot raised. */
  onSnapshot(snapshot: StreamSnapshot, unit: number, at: number): Ask | undefined {
    this.snapshots += 1;
    this.recent.push(
      `unit ${String(unit)} ${snapshot.state} turn ${String(snapshot.turn)} lock ${snapshot.speaker?.lock ?? '-'} verdict ${snapshot.speaker?.verdict ?? '-'} ask ${String(snapshot.speaker?.ask ?? '-')} last ${snapshot.last === undefined ? '-' : `${String(snapshot.last.turn)}:${snapshot.last.outcome}`}`,
    );
    if (this.recent.length > 60) this.recent.shift();
    this.lastNonce = snapshot.nonce;
    if (snapshot.error !== undefined) this.errors.push(snapshot.error.code);
    const open = this.turnOf(snapshot.turn);
    if (snapshot.began !== undefined) open.beganUnit = snapshot.began;
    if (snapshot.words !== undefined) {
      const spoken = this.turnOf(snapshot.words.turn);
      spoken.wordsAt ??= at;
      spoken.words = (snapshot.words.offset === 0 ? '' : (spoken.words ?? '')) + snapshot.words.text;
      spoken.wordLog ??= [];
      spoken.wordLog.push({ at, text: spoken.words });
    }
    let raised: Ask | undefined;
    const speaker = snapshot.speaker;
    if (speaker !== undefined) {
      if (this.lockTimeline.at(-1)?.lock !== speaker.lock) this.lockTimeline.push({ unit, lock: speaker.lock, at });
      if (speaker.verdict !== undefined) {
        open.earlyVerdict ??= speaker.verdict;
        open.finalVerdict = speaker.verdict;
        open.verdicts ??= [];
        if (open.verdicts.at(-1) !== speaker.verdict) open.verdicts.push(speaker.verdict);
      }
      if (speaker.ask !== undefined && !this.asks.some(each => each.id === speaker.ask)) {
        raised = { id: speaker.ask, unit, at };
        this.asks.push(raised);
      }
    }
    if (snapshot.last !== undefined) {
      const done = this.turnOf(snapshot.last.turn);
      if (done.outcome === undefined) {
        done.outcome = snapshot.last.outcome;
        if (snapshot.last.code !== undefined) done.code = snapshot.last.code;
        if (snapshot.last.sendId !== undefined) done.sendId = snapshot.last.sendId;
        done.outcomeUnit = unit;
        done.outcomeAt = at;
      }
    }
    return raised;
  }

  answered(id: number, answer: SpeakerAnswer, unit: number): void {
    const ask = this.asks.find(each => each.id === id);
    if (ask !== undefined) {
      ask.answered = answer;
      ask.answeredUnit = unit;
    }
  }

  result(): readonly TurnRecord[] {
    return [...this.turns.values()].sort((a, b) => a.turn - b.turn);
  }
}
