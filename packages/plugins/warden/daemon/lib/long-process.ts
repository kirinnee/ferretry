/**
 * A long process: real work or a broken loop?
 *
 * `sus_subprocess` (sus.ts) flags a command only when NOTHING moves for 10 (busy: 30) minutes. A loop that prints the same line for
 * ever looks alive to it, and a quiet real build looks dead. This is the judge that tells them apart, with cheap facts and no model:
 *
 *  - the processor time of the whole command tree: growing or not;
 *  - its output: growing or not, and whether the SAME few lines come again and again (numbers and clocks taken out);
 *  - its folder: files changing or not.
 *
 * It looks at a command after 15 minutes, then 30, then 60 (growing); a known long one (a build, a test run, a server, a watcher, or
 * one the ferret declared) starts at 30. One look gives a reading, never a verdict: a loop or a dead command is SURE only when two
 * looks in a row agree. A sure one is told to its lead, once, with the facts, unless the ferret itself works on beside it ({@link worksOn}):
 * a program it left running is no news then. A reading that is not sure is the old flag's
 * (Jev). While it waits for a look the flag is held back and the quiet clock runs on ({@link LongVerdict}). Nothing here ends a program.
 *
 * Pure: facts and clock arrive through the arguments.
 */

import { type LivenessSample, type LongVerdict, meaningfulPaneText } from './liveness.ts';

const MINUTE_MS = 60_000;
/** The windows between looks, minutes: the first look comes after the first, the next after the second, and so on; the last repeats. */
const LONG_WINDOWS_MINUTES = [15, 30, 60] as const;
/** The first window of a command known to be long (a build, a test run, a server, a watcher, a declared wait). */
const KNOWN_LONG_FIRST_WINDOW = 1;
/** A command tree that used less than this much processor time since the last look did no work. */
const IDLE_CPU_SECONDS = 2;
/** How many tail lines of the screen are compared. */
const TAIL_LINES = 12;

type LongReading = 'real' | 'loop' | 'dead' | 'unknown';

/** What one look sees of one command. A field that could not be read is absent and is no evidence either way. */
interface LongFacts {
  /** Processor time (user + system) of the command and everything under it, seconds. */
  readonly cpuSeconds?: number;
  /** The visible screen, masked. */
  readonly screen?: string;
  /** A signature of the files in the command's folder (newest change and count): it moves when files do. */
  readonly filesSignature?: string;
}

/** What is remembered of one look. No screen text is kept, only what it is compared by. */
interface LongLook {
  readonly at: number;
  readonly reading: LongReading;
  readonly cpuSeconds?: number;
  /** The raw screen tail's key and its numbers-and-clocks-removed key. */
  readonly rawKey?: string;
  readonly shapeKey?: string;
  /** The counters the screen shows (n of m, a percent) added up: real progress is only these numbers going up. */
  readonly progress?: number;
  readonly filesSignature?: string;
}

/** What is remembered of one command (identified by Terminals' key, `pid:<n>`). */
export interface LongState {
  readonly key: string;
  /** When this command was first seen running. */
  readonly since: number;
  /** The looks so far, newest last (bounded). */
  readonly looks: readonly LongLook[];
  /** When the next look is due. */
  readonly nextLookAt: number;
  /** The lead was told about this command already (once). */
  readonly told?: LongReading;
  /** The ferret's turn state at the last tick (working, your-turn, ...): a change before the first look re-takes the baseline. */
  readonly phase?: string;
}

const verdictOf = (step: LongStep): LongVerdict => {
  if (step.kind === 'sure' || !step.hold) return 'quiet';
  return step.kind === 'waiting' ? 'waiting' : 'working';
};

type LongStep =
  /** Not yet time to look: hold the old flag back, the first look decides. */
  | { readonly kind: 'waiting'; readonly state: LongState; readonly hold: boolean }
  /** A look was taken and the command is real, or the picture is not sure: nothing is told. */
  | { readonly kind: 'looked'; readonly state: LongState; readonly reading: LongReading; readonly hold: boolean }
  /** Two looks agree on a loop or a dead command: tell its lead, once. */
  | {
      readonly kind: 'sure';
      readonly state: LongState;
      readonly reading: 'loop' | 'dead';
      readonly sentence: string;
    };

const MAX_LOOKS = 6;
/**
 * A command that is not the youngest at a look (a status line, a hook starts for a moment) or that one look does not see is parked this
 * long with its looks and its processor sum; it goes on where it was if it comes back. A command really gone is forgotten after it.
 */
const PARK_MS = 10 * MINUTE_MS;
/** A command may have run this long before the judge heard of it (it began behind an older one): its first look counts from then, never from longer ago. */
const HEARD_LATE_MS = 2 * MINUTE_MS;
/** A ferret whose model wrote this lately works on, whatever stands beside it. As long as a command may be quiet before its ferret is told as hanging. */
const WORKS_ON_MS = 20 * MINUTE_MS;
/** A time of the model may lie this far ahead of the clock; further ahead it is a wrong time, and proves no work. */
const AHEAD_MS = MINUTE_MS;
/** How many parked commands one ferret keeps. */
const MAX_PARKED = 6;
/** A kept answer is good this long after the last whole look (a ferret at rest has a whole look every 60 s). */
const KEPT_ANSWER_MS = 2 * MINUTE_MS;

/** A short stable key of a text (FNV-1a over its code units), enough to compare two screens. */
function keyOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/** The last lines of a screen: blank ones dropped, whitespace folded. */
function tailLines(screen: string): readonly string[] {
  return screen
    .split('\n')
    .map(line => line.replace(/\s+/gu, ' ').trim())
    .filter(line => line !== '')
    .slice(-TAIL_LINES);
}

/** A line with its clocks, counters, percentages, ids and spinner marks taken out: what is left is what is SAID. */
export function lineShape(line: string): string {
  return line
    .replace(/[\u2800-\u28ff|/\\\-.·•●○◐◑◒◓⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]+\s*$/gu, '')
    .replace(/\b[0-9a-f]{7,40}\b/giu, '#')
    .replace(/\d+(?:[.,:]\d+)*/gu, '#')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** The two keys of a screen: the raw tail (moves when anything is printed) and its shape (moves only when something NEW is said). */
export function screenKeys(screen: string): {
  readonly rawKey: string;
  readonly shapeKey: string;
  readonly progress: number;
} {
  const lines = tailLines(screen);
  let progress = 0;
  for (const line of lines)
    for (const match of line.matchAll(/\b(\d+)\s*\/\s*\d+\b|\b(\d+(?:\.\d+)?)\s*%/gu))
      progress += Number(match[1] ?? match[2]);
  return { rawKey: keyOf(lines.join('\n')), shapeKey: keyOf(lines.map(lineShape).join('\n')), progress };
}

/** The screen facts a look read, short enough for one journal line: the same keys the reading compares, never the text. */
function why(screen: string): { screenKey: string; shapeKey: string; progress: number } {
  const keys = screenKeys(screen);
  return { screenKey: keys.rawKey.slice(0, 8), shapeKey: keys.shapeKey.slice(0, 8), progress: keys.progress };
}

/** Whether the command's name says it is meant to run long: a build, a test run, a server, a watcher. */
function knownLong(argv: string | undefined): boolean {
  if (argv === undefined) return false;
  return /\b(?:build|test|tests|bench|compile|tsc|vite|webpack|rollup|esbuild|turbo|nx|make|cmake|ninja|cargo|gradle|mvn|pytest|jest|vitest|playwright|serve|server|dev|watch|install|download|docker|nix|gh)\b/iu.test(
    argv,
  );
}

/** When the first look of a command is due, from when it was first seen. */
const firstLookAt = (since: number, declaredOrKnownLong: boolean): number =>
  since + (LONG_WINDOWS_MINUTES[declaredOrKnownLong ? KNOWN_LONG_FIRST_WINDOW : 0] ?? 15) * MINUTE_MS;

/** The window after the n-th look (1-based): 15, 30, 60 and then 60 again; a known long one starts one step in. */
function windowAfter(looksTaken: number, declaredOrKnownLong: boolean): number {
  const index = Math.min(
    LONG_WINDOWS_MINUTES.length - 1,
    looksTaken + (declaredOrKnownLong ? KNOWN_LONG_FIRST_WINDOW : 0),
  );
  return (LONG_WINDOWS_MINUTES[index] ?? 60) * MINUTE_MS;
}

/**
 * What one look reads, against the look before it.
 *  - REAL: the processor worked, or something NEW was printed, or files changed;
 *  - LOOP: the same lines again and again (the screen moved, its shape did not, no counter went up) AND the processor idle;
 *  - DEAD: no processor time, no output, no files since the last look;
 *  - UNKNOWN: the facts needed are missing (a first look, or nothing could be read).
 */
export function readLook(previous: LongLook | undefined, facts: LongFacts): LongLook['reading'] {
  if (previous === undefined) return 'unknown';
  const keys = facts.screen === undefined ? undefined : screenKeys(facts.screen);
  const filesMoved =
    facts.filesSignature !== undefined &&
    previous.filesSignature !== undefined &&
    facts.filesSignature !== previous.filesSignature;
  const outputMoved = keys !== undefined && previous.rawKey !== undefined && keys.rawKey !== previous.rawKey;
  const sameWords = keys !== undefined && previous.shapeKey !== undefined && keys.shapeKey === previous.shapeKey;
  const progressUp = keys !== undefined && previous.progress !== undefined && keys.progress > previous.progress;
  const cpuUsed =
    facts.cpuSeconds !== undefined && previous.cpuSeconds !== undefined
      ? facts.cpuSeconds - previous.cpuSeconds
      : undefined;
  const cpuWorked = cpuUsed !== undefined && cpuUsed >= IDLE_CPU_SECONDS;
  if (filesMoved || progressUp || cpuWorked) return 'real';
  if (outputMoved) {
    // The same words again and again, with the processor known to be idle: a loop. Anything less sure is unknown, never a loop.
    if (!sameWords) return 'real';
    return cpuUsed === undefined ? 'unknown' : 'loop';
  }
  // A silent command whose processor time is unknown is not proven dead.
  if (cpuUsed === undefined || keys === undefined) return 'unknown';
  return 'dead';
}

/** Whether the ferret itself goes on: its model wrote lately. A look that read no time of the model proves nothing, and is no work. */
const worksOn = (model: LivenessSample['model'], nowMs: number): boolean => {
  const quietMs = model?.at === undefined ? Number.NaN : nowMs - Date.parse(model.at);
  return quietMs >= -AHEAD_MS && quietMs < WORKS_ON_MS;
};

const minutes = (ms: number): number => Math.max(1, Math.round(ms / MINUTE_MS));

/** The one sentence the lead is told: what, since when, what was seen. */
function longSentence(input: {
  readonly reading: 'loop' | 'dead';
  readonly command: string;
  readonly sinceMs: number;
  readonly nowMs: number;
}): string {
  const how =
    input.reading === 'loop'
      ? 'it keeps printing the same lines again and again (only numbers and clocks change), or it only waits for something elsewhere: look before you stop it'
      : 'it used no processor time and printed nothing over the last two looks, or it only waits for something elsewhere: look before you stop it';
  return `\`${input.command}\` has run for ${String(minutes(input.nowMs - input.sinceMs))} min and looks broken: ${how}.`;
}

/**
 * One tick for one running command. `state` is what was remembered of it (absent, or another command: a fresh start).
 * Returns the new state and what to do. `hold` says the old "nothing moves" flag is to wait: until the first look and while the
 * newest reading is REAL, the look is the judge, not the quiet clock.
 */
export function stepLongProcess(input: {
  readonly state: LongState | undefined;
  readonly key: string;
  readonly nowMs: number;
  readonly facts: LongFacts;
  readonly argv?: string;
  /** The ferret declared a long wait (`fy signal working --for`). */
  readonly declared: boolean;
  /** Seen running since (Terminals' own start, when known); else now. */
  readonly seenSinceMs?: number;
  /** The ferret's turn state now. A command started in the middle of a turn is baselined while the screen is still that turn's. */
  readonly phase?: string;
}): LongStep {
  const long = input.declared || knownLong(input.argv);
  const start = input.state?.key === input.key ? input.state : undefined;
  const since = start?.since ?? Math.min(input.nowMs, input.seenSinceMs ?? input.nowMs);
  const keys = input.facts.screen === undefined ? undefined : screenKeys(input.facts.screen);
  const baseline: LongLook = {
    at: input.nowMs,
    reading: 'unknown',
    ...(input.facts.cpuSeconds === undefined ? {} : { cpuSeconds: input.facts.cpuSeconds }),
    ...(keys === undefined ? {} : keys),
    ...(input.facts.filesSignature === undefined ? {} : { filesSignature: input.facts.filesSignature }),
  };
  if (start === undefined) {
    const next: LongState = {
      key: input.key,
      since,
      looks: [baseline],
      nextLookAt: firstLookAt(since, long),
      ...(input.phase === undefined ? {} : { phase: input.phase }),
    };
    // A command found already old is looked at when due; its first reading is a baseline.
    return { kind: 'waiting', state: next, hold: true };
  }
  // A command put in the background ends the turn it began in: the screen then says other words than at the baseline (the turn closing,
  // the prompt coming back), and a look that compared with it would read "real" for a command that did nothing. Until the first look the
  // baseline is therefore taken again whenever the ferret's turn state changes; the command's own start (`since`) and look time stay.
  if (start.looks.length === 1 && input.phase !== undefined && input.phase !== start.phase)
    return { kind: 'waiting', state: { ...start, looks: [baseline], phase: input.phase }, hold: true };
  if (input.nowMs < start.nextLookAt) {
    const last = start.looks.at(-1);
    return { kind: 'waiting', state: start, hold: last?.reading === 'real' || start.looks.length < 2 };
  }
  const previous = start.looks.at(-1);
  const reading = readLook(previous, input.facts);
  const look: LongLook = { ...baseline, reading };
  const looks = [...start.looks, look].slice(-MAX_LOOKS);
  const taken = looks.length - 1;
  const state: LongState = {
    key: start.key,
    since: start.since,
    looks,
    nextLookAt: input.nowMs + windowAfter(taken, long),
    ...(start.told === undefined ? {} : { told: start.told }),
    ...(input.phase === undefined ? {} : { phase: input.phase }),
  };
  const before = start.looks.at(-1)?.reading;
  const sure = (reading === 'loop' || reading === 'dead') && before === reading;
  if (sure && start.told === undefined) {
    return {
      kind: 'sure',
      state: { ...state, told: reading },
      reading,
      sentence: longSentence({
        reading,
        command: (input.argv ?? 'a command').slice(0, 80),
        sinceMs: start.since,
        nowMs: input.nowMs,
      }),
    };
  }
  // REAL holds the old flag back until the next look; a reading that is not sure (or already told) lets it through as before.
  return { kind: 'looked', state, reading, hold: reading === 'real' };
}

// ── the look, remembered per ferret between ticks ─────────────────────────────────────────────────────────────────────
interface LongProcessTell {
  readonly sessionId: string;
  /** The owner drives this ferret: the line is only told, one sentence, no key. */
  readonly driven: boolean;
  readonly sentence: string;
  /** Stable per command and verdict: the same one again is the same line. */
  readonly sendId: string;
}

interface LongProcessPorts {
  /** Tell the lead (or say it in one line for a driven ferret). Resolves true when the line was taken; false/throw: tried again at the next look. */
  tell(input: LongProcessTell): Promise<boolean>;
  warn?(what: string, detail: { readonly ferret: string; readonly error: string }): void;
  /** One journal line for every look that was taken (not for a tick that only waited): what it read, so a walk can see it. */
  note?(
    what: string,
    detail: {
      readonly ferret: string;
      readonly key: string;
      readonly command: string;
      readonly reading: LongReading | 'sure-loop' | 'sure-dead';
      readonly holdsOldFlag: boolean;
      /** Why it read what it read: the command tree's processor activity added up so far (s), the screen's two keys and its progress count. */
      readonly activitySeconds?: number;
      readonly screenKey?: string;
      readonly shapeKey?: string;
      readonly progress?: number;
    },
  ): void;
  /** One journal line when a command's state starts, goes away or comes back, and why (never its text). */
  noteState?(
    what: string,
    detail: { readonly ferret: string; readonly key: string; readonly why: string; readonly other?: string },
  ): void;
}

export class LongProcessService {
  private readonly states = new Map<string, LongState>();
  /**
   * Processor ACTIVITY per command: the changes of the tree's processor sum from tick to tick, added up without their sign. Two looks are
   * two instants, and a run of short programs (hooks, a script) shows nearly the same sum at both; their coming and going adds up to
   * many seconds, while a retry loop's tiny curl stays under the idle line.
   */
  private readonly activity = new Map<
    string,
    { readonly key: string; readonly lastMs: number | undefined; readonly seconds: number }
  >();

  /** Commands that went away for a moment, per ferret and key, with their looks and processor sum: they go on if they come back. */
  private readonly parked = new Map<
    string,
    {
      readonly ferret: string;
      readonly state: LongState;
      readonly activity:
        | { readonly key: string; readonly lastMs: number | undefined; readonly seconds: number }
        | undefined;
      readonly atMs: number;
    }
  >();

  /** The answer of the last WHOLE look of each ferret, handed back for a look that carries nothing about any command. */
  private readonly kept = new Map<string, { readonly atMs: number; readonly verdict: LongVerdict }>();

  constructor(private readonly ports: LongProcessPorts) {}

  /**
   * One tick for one ferret; returns what the judge says of its command now ({@link LongVerdict}). Never throws.
   * A screen-only look (no command key, no processor time, and no word that no command runs) says nothing about any command: it gives
   * back the LAST whole look's answer, builds no processor sum and counts as no look. Only a whole look moves the judge.
   */
  async look(
    target: {
      readonly id: string;
      readonly mode?: string;
      readonly turnState?: string;
      /** When its command began, as the monitor saw it. */
      readonly commandSinceMs?: number;
    },
    sample: Pick<
      LivenessSample,
      'subprocessKey' | 'subprocessAlive' | 'pane' | 'treeCpuMs' | 'subprocessName' | 'model'
    >,
    nowMs: number,
    declared: boolean,
  ): Promise<LongVerdict> {
    if (sample.subprocessKey === undefined && sample.treeCpuMs === undefined && sample.subprocessAlive !== false) {
      const kept = this.kept.get(target.id);
      if (kept !== undefined && nowMs - kept.atMs <= KEPT_ANSWER_MS) return kept.verdict;
      // The answer ran out: it holds nothing any more, but the command is NOT forgotten (a busy machine can leave a gap between whole
      // looks; forgetting there restarted the 15 minutes every time and look 2 never came). A whole look that says no command runs, or
      // another command's key, ends it.
      this.kept.delete(target.id);
      return 'quiet';
    }
    const verdict = await this.lookWhole(target, sample, nowMs, declared);
    if (sample.subprocessKey === undefined) this.kept.delete(target.id);
    // A look counts once: what is handed back until the next whole look is only the wait for it.
    else this.kept.set(target.id, { atMs: nowMs, verdict: verdict === 'working' ? 'waiting' : verdict });
    return verdict;
  }

  /** Puts the ferret's current command aside (its looks and processor sum kept) for a while; the ferret then has none. */
  private park(id: string, nowMs: number, why: string, other?: string): void {
    const state = this.states.get(id);
    if (state !== undefined) {
      this.parked.set(`${id}|${state.key}`, { ferret: id, state, activity: this.activity.get(id), atMs: nowMs });
      this.ports.noteState?.('warden: long-process command', {
        ferret: id,
        key: state.key,
        why,
        ...(other === undefined ? {} : { other }),
      });
    }
    this.states.delete(id);
    this.activity.delete(id);
    const mine = [...this.parked].filter(([, entry]) => entry.ferret === id);
    for (const [name, entry] of mine) if (nowMs - entry.atMs > PARK_MS) this.parked.delete(name);
    const live = mine.filter(([name]) => this.parked.has(name)).toSorted(([, a], [, b]) => a.atMs - b.atMs);
    for (const [name] of live.slice(0, Math.max(0, live.length - MAX_PARKED))) this.parked.delete(name);
  }

  /** The key seen now: the command in front goes aside if it is another one, and a parked one with this key goes on where it was. */
  private comeBack(id: string, key: string, nowMs: number): void {
    const current = this.states.get(id);
    if (current !== undefined && current.key !== key) this.park(id, nowMs, 'another command', key);
    if (this.states.get(id)?.key === key) return;
    const name = `${id}|${key}`;
    const parked = this.parked.get(name);
    this.parked.delete(name);
    if (parked !== undefined && nowMs - parked.atMs <= PARK_MS) {
      this.states.set(id, parked.state);
      if (parked.activity !== undefined) this.activity.set(id, parked.activity);
      this.ports.noteState?.('warden: long-process command', { ferret: id, key, why: 'came back' });
    } else this.ports.noteState?.('warden: long-process command', { ferret: id, key, why: 'new command' });
  }

  private async lookWhole(
    target: {
      readonly id: string;
      readonly mode?: string;
      readonly turnState?: string;
      readonly commandSinceMs?: number;
    },
    sample: Pick<LivenessSample, 'subprocessKey' | 'pane' | 'treeCpuMs' | 'subprocessName' | 'model'>,
    nowMs: number,
    declared: boolean,
  ): Promise<LongVerdict> {
    const key = sample.subprocessKey;
    if (key === undefined) {
      this.park(target.id, nowMs, 'no command seen');
      return 'quiet';
    }
    try {
      this.comeBack(target.id, key, nowMs);
      const seen = this.activity.get(target.id);
      const base = seen?.key === key ? seen : { key, lastMs: undefined, seconds: 0 };
      const activity =
        sample.treeCpuMs === undefined
          ? base
          : {
              key,
              lastMs: sample.treeCpuMs,
              seconds: base.seconds + (base.lastMs === undefined ? 0 : Math.abs(sample.treeCpuMs - base.lastMs) / 1000),
            };
      this.activity.set(target.id, activity);
      const step = stepLongProcess({
        state: this.states.get(target.id),
        key,
        nowMs,
        facts: {
          ...(sample.treeCpuMs === undefined ? {} : { cpuSeconds: activity.seconds }),
          ...(sample.pane === undefined ? {} : { screen: meaningfulPaneText(sample.pane) }),
        },
        declared,
        ...(sample.subprocessName === undefined ? {} : { argv: sample.subprocessName }),
        ...(target.turnState === undefined ? {} : { phase: target.turnState }),
        ...(target.commandSinceMs === undefined
          ? {}
          : { seenSinceMs: Math.max(target.commandSinceMs, nowMs - HEARD_LATE_MS) }),
      });
      if (step.kind !== 'waiting')
        this.ports.note?.('warden: long-process look', {
          ferret: target.id,
          key,
          command: sample.subprocessName ?? '',
          reading: step.kind === 'sure' ? (step.reading === 'loop' ? 'sure-loop' : 'sure-dead') : step.reading,
          holdsOldFlag: step.kind === 'looked' ? step.hold : false,
          ...(sample.treeCpuMs === undefined ? {} : { activitySeconds: Math.round(activity.seconds * 10) / 10 }),
          ...(sample.pane === undefined ? {} : why(meaningfulPaneText(sample.pane))),
        });
      if (step.kind !== 'sure') {
        this.states.set(target.id, step.state);
        return verdictOf(step);
      }
      const { told: _unsent, ...open } = step.state;
      // Nobody waits for it: no word, and it is not marked told. Should the ferret stop and wait for it, the next look says it.
      if (worksOn(sample.model, nowMs)) {
        this.ports.noteState?.('warden: long-process word', { ferret: target.id, key, why: 'the ferret works on' });
        this.states.set(target.id, open);
        return 'quiet';
      }
      const told = await this.ports
        .tell({
          sessionId: target.id,
          driven: target.mode === 'interactive',
          sentence: step.sentence,
          sendId: `long-process:${target.id}:${key}:${step.reading}`,
        })
        .catch(() => false);
      // A line that was not taken is tried again at the next look: the command is not marked told.
      this.states.set(target.id, told ? step.state : open);
      return 'quiet';
    } catch (error) {
      this.ports.warn?.('warden: the long-process look failed', { ferret: target.id, error: String(error) });
      return 'quiet';
    }
  }
}
