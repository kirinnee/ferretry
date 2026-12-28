import type { MachineHold } from '@ferretry/kernel/contract';
import { bytesText, type SystemView } from '../../../contract/index.ts';

/** Whole percent of a ratio, never above 100 or below 0. */
const percent = (ratio: number): number => Math.min(100, Math.max(0, Math.round(ratio * 100)));

/** What the kernel's own start decision can stand on, in the order it weighs them (a winner beats the rest). */
export type Cause = 'daemon-memory' | 'memory' | 'load' | 'disk' | 'delay';

export interface HeadlineFacts {
  readonly hold: SystemView['hold'];
  /** Every cause the kernel names as active now (its strain), in weight order: the winner is one of them. */
  readonly causes: readonly Cause[];
  /** Free share of memory, 0..1; absent when not known. */
  readonly freeRatio: number | undefined;
  readonly freeMemoryBytes: number | null;
  readonly diskFreeRatio: number | undefined;
  /** What the kernel says of a disk that holds starts: free, and wanted before they go on. */
  readonly diskHold: MachineHold['disk'];
  readonly loadPercent: number | undefined;
  readonly daemonRssBytes: number | null;
  readonly p99Ms: number | null;
  /** The names of the ferrets the kernel slowed one by one. */
  readonly slowed: readonly string[];
  /** The ferrets together went past the fleet's soft limit: all are slowed. */
  readonly fleetSlowed: boolean;
  /** What was not read, in words that complete "… is not known" (free memory, free disk space, …). */
  readonly unread: readonly string[];
}

const START_HOLD = 'New automatic ferrets wait: ';
const SELF_START = 'Ferrets you start yourself still start.';

const ALSO: Readonly<Record<Cause | 'slowed', string>> = {
  'daemon-memory': 'Ferretry holds a lot of memory',
  memory: 'memory is low',
  load: 'the machine is busy',
  disk: 'the disk is nearly full',
  delay: 'Ferretry is slow to answer',
  slowed: 'ferrets are slowed',
};

const listed = (parts: readonly string[]): string =>
  parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;

/**
 * The worst thing first, one sentence with one number and one consequence. The order is the weight: a start hold the kernel
 * made, then optional work it paused, then ferrets the kernel slowed, then nothing. The words come from the KERNEL's own decision
 * (`hold` and its strain); no second set of limits lives here. A second problem is named in `also`. "All fine" is said only when
 * every reading was read and fine: a reading that was not there is named, and a hold the kernel could not make is "Not known".
 */
export function headlineOf(facts: HeadlineFacts): SystemView['headline'] {
  const { hold } = facts;
  if (hold === null)
    return {
      kind: 'unknown',
      tone: 'unknown',
      text: 'Not known: this machine’s load and memory could not be read.',
      ...(facts.slowed.length > 0 || facts.fleetSlowed ? { also: `Also: ${ALSO.slowed}.` } : {}),
    };
  if (hold.holdStarts || hold.shedOptional || facts.causes.length > 0) {
    const winner = facts.causes.includes(hold.reason as Cause) ? (hold.reason as Cause) : facts.causes[0];
    const cause = {
      memory: `memory is low${facts.freeRatio === undefined ? '' : ` (${percent(facts.freeRatio)}% free)`}.`,
      'daemon-memory': `Ferretry itself holds ${facts.daemonRssBytes === null ? 'a lot of' : bytesText(facts.daemonRssBytes)} memory.`,
      load: `the machine is busy${facts.loadPercent === undefined ? '' : ` (${facts.loadPercent}% load per core)`}.`,
      delay: `Ferretry is slow to answer${facts.p99Ms === null ? '' : ` (${Math.round(facts.p99Ms)} ms delay)`}.`,
      disk:
        facts.diskHold === undefined
          ? `the disk is nearly full${facts.diskFreeRatio === undefined ? '' : `: ${percent(facts.diskFreeRatio)}% free`}.`
          : `the disk is nearly full: ${bytesText(facts.diskHold.freeBytes)} free, they wait for ${bytesText(facts.diskHold.wantBytes)}.`,
    }[winner ?? 'delay'];
    const rest = [
      ...facts.causes.filter(each => each !== winner).map(each => ALSO[each]),
      ...(facts.slowed.length > 0 || facts.fleetSlowed ? [ALSO.slowed] : []),
    ];
    const also = rest.length === 0 ? undefined : `Also: ${rest.join(', ')}.`;
    return hold.holdStarts
      ? {
          kind: 'start-hold',
          tone: 'problem',
          text: `${START_HOLD}${cause}`,
          also: also ?? SELF_START,
        }
      : {
          kind: 'optional-paused',
          tone: 'problem',
          text: `Optional background work is paused: ${cause}`,
          ...(also === undefined ? {} : { also }),
        };
  }
  if (facts.fleetSlowed)
    return {
      kind: 'ferrets-slowed',
      tone: 'problem',
      text: 'All ferrets are slowed: together they reached the memory limit.',
    };
  if (facts.slowed.length > 0) {
    const [first, second] = facts.slowed;
    const text =
      facts.slowed.length === 1
        ? `${first} is slowed: it reached its memory limit.`
        : facts.slowed.length === 2
          ? `${first} and ${second} are slowed: they reached their memory limit.`
          : `${String(facts.slowed.length)} ferrets are slowed: they reached their memory limit.`;
    return { kind: 'ferrets-slowed', tone: 'problem', text };
  }
  if (facts.unread.length > 0)
    return {
      kind: 'partly-unknown',
      tone: 'unknown',
      text: `Nothing is wrong in what could be read. Not known: ${listed(facts.unread)}.`,
    };
  return {
    kind: 'ok',
    tone: 'ok',
    text:
      facts.freeMemoryBytes === null ? 'All fine.' : `All fine. ${bytesText(facts.freeMemoryBytes)} of memory free.`,
  };
}
