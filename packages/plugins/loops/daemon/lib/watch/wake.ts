/**
 * Waking the lead (E12). The words are Part D's `wakeLine` (fixed labels and numbers, never probe text) with the task's id in
 * front; the send is the loops runner's own voice (mailbox caller `loops`, label `action`). The send id names the task and
 * the TICK, so a wake sent twice for one tick (a crash between the send and the write that records it) is ONE message.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import { epochMs } from '@ferretry/std';
import type { WatchSpec } from '../../../contract/index.ts';

/** `9:02 AM`, in the owner's zone: Pacific time (the owner's standing rule). */
export const pacificTime = (at: Instant): string =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }).format(
    epochMs(at),
  );

export interface WakeSender {
  /** Delivers `message` to the lead; `false` means it was refused or could not be sent (the check is then retried). */
  send(lead: FerretId, sendId: string, message: string): Promise<boolean>;
}

export const wakeMessage = (task: string, line: string): string => `Watch ${task}: ${line}`;
export const wakeSendId = (task: string, tick: Instant): string => `watch:${task}:${String(epochMs(tick))}`;

/** A word for the shell: single quotes, a quote inside it closed, escaped and opened again. A dollar sign, a backtick and a double quote stay what they are. */
export const shellWord = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** One rule of a spec as the `--rule` word the CLI reads (the other way of `parseRuleFlag`). */
const ruleWord = (rule: WatchSpec['rules'][number]): string => {
  switch (rule.kind) {
    case 'exit-nonzero':
    case 'changed':
      return rule.kind;
    case 'threshold':
      return `${rule.op}:${String(rule.limit)}`;
    case 'contains':
      return `${rule.ignoreCase ? 'icontains' : 'contains'}:${rule.text}`;
    case 'not-contains':
      return `${rule.ignoreCase ? 'inot-contains' : 'not-contains'}:${rule.text}`;
  }
};

/**
 * The command that starts a watch anew, as a ferret types it (its own runtime asks for it as for any command): EVERY flag of the spec, each value in single quotes
 * the way a shell reads it, so a target with quotes, `$(...)`, `$NAME` or a backtick reaches `fy` as written and nothing is run while it is typed. An end that has
 * passed is left out (and the watch then runs until it is stopped or its task ends).
 */
export const restartLine = (task: string, spec: WatchSpec, nowMs: number = Date.now()): string => {
  const parts = [
    `fy watch start ${task}`,
    `--probe ${shellWord(spec.probe.kind)}`,
    `--target ${shellWord(spec.probe.target)}`,
    `--every ${String(spec.everySec)}`,
    `--timeout ${String(spec.probe.timeoutSec)}`,
    ...spec.rules.map(rule => `--rule ${shellWord(ruleWord(rule))}`),
    ...(spec.window !== 'forever' && Date.parse(spec.window.until) > nowMs
      ? [`--until ${shellWord(spec.window.until)}`]
      : []),
    `--wake ${shellWord(spec.wake)}`,
    ...(spec.decisionApi ? ['--api'] : []),
    ...(spec.modelFilter ? ['--model'] : []),
  ];
  return parts.join(' ');
};
