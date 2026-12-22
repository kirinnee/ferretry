import type { SystemView } from '../../../contract/index.ts';

/** Whole percent of a ratio, never above 100 or below 0. */
const percent = (ratio: number): number => Math.min(100, Math.max(0, Math.round(ratio * 100)));

/** `6.4 GB`, `820 MB`: two units are plenty for a sentence a person reads in a second. */
function bytesWords(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  if (gb >= 10) return `${Math.round(gb)} GB`;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

export interface HeadlineFacts {
  readonly hold: SystemView['hold'];
  /** Free share of memory, 0..1; absent when not known. */
  readonly freeRatio: number | undefined;
  readonly freeMemoryBytes: number | null;
  readonly diskFreeRatio: number | undefined;
  readonly loadPercent: number | undefined;
  readonly daemonRssBytes: number | null;
  readonly p99Ms: number | null;
  /** The names of the ferrets the kernel slowed. */
  readonly slowed: readonly string[];
}

const START_HOLD = 'New automatic ferrets wait: ';
const SELF_START = 'Ferrets you start yourself still start.';

/**
 * The worst thing first, one sentence with one number and one consequence. The order is the weight: a start hold the kernel
 * made, then optional work it paused, then ferrets the kernel slowed, then nothing. The lines come from the KERNEL's own
 * decision (`hold`); no second set of limits lives here. A hold the kernel could not make is "Not known", never "All fine".
 */
export function headlineOf(facts: HeadlineFacts): SystemView['headline'] {
  const { hold } = facts;
  if (hold === null)
    return {
      kind: 'unknown',
      tone: 'unknown',
      text: 'Not known: this machine’s load and memory could not be read.',
    };
  if (hold.holdStarts || hold.shedOptional) {
    const cause = {
      memory: `memory is low${facts.freeRatio === undefined ? '' : ` (${percent(facts.freeRatio)}% free)`}.`,
      'daemon-memory': `Ferretry itself holds ${facts.daemonRssBytes === null ? 'a lot of' : bytesWords(facts.daemonRssBytes)} memory.`,
      load: `the machine is busy${facts.loadPercent === undefined ? '' : ` (${facts.loadPercent}% load per core)`}.`,
      delay: `Ferretry is slow to answer${facts.p99Ms === null ? '' : ` (${Math.round(facts.p99Ms)} ms delay)`}.`,
      disk: `the disk is nearly full${facts.diskFreeRatio === undefined ? '' : `: ${percent(facts.diskFreeRatio)}% free`}.`,
      healthy: 'the machine is under strain.',
    }[hold.reason];
    return hold.holdStarts
      ? { kind: 'start-hold', tone: 'problem', text: `${START_HOLD}${cause}`, also: SELF_START }
      : { kind: 'optional-paused', tone: 'problem', text: `Optional background work is paused: ${cause}` };
  }
  if (facts.slowed.length > 0) {
    const [first, second] = facts.slowed;
    const who =
      facts.slowed.length === 1
        ? `${first} is slowed: it reached its memory limit.`
        : facts.slowed.length === 2
          ? `${first} and ${second} are slowed: they reached their memory limit.`
          : `${String(facts.slowed.length)} ferrets are slowed: they reached their memory limit.`;
    return { kind: 'ferrets-slowed', tone: 'problem', text: who };
  }
  return {
    kind: 'ok',
    tone: 'ok',
    text:
      facts.freeMemoryBytes === null ? 'All fine.' : `All fine. ${bytesWords(facts.freeMemoryBytes)} of memory free.`,
  };
}
