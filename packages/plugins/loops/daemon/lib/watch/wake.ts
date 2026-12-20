/**
 * Waking the lead (E12). The words are Part D's `wakeLine` (fixed labels and numbers, never probe text) with the task's id in
 * front; the send is the loops runner's own voice (mailbox caller `loops`, label `action`). The send id names the task and
 * the TICK, so a wake sent twice for one tick (a crash between the send and the write that records it) is ONE message.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import { epochMs } from '@ferretry/std';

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
