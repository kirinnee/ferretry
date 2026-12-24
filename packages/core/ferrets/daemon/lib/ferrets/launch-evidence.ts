import type { Instant } from '@ferretry/std';
import type { FerretLoginChange, FerretLoginTimeline } from '../../../contract/ports/insights.port.ts';
import type { FerretRecord } from '../../../contract/ids.ts';

/**
 * WHAT EVERY LAUNCH LEAVES BEHIND, in the ferret's OWN record (`ferret.json`), so the evidence is committed by the very
 * write that publishes the launch (one write, one failure mode): when it began, the login it ran on, and whether it opened
 * a NEW conversation. Values-free: an instant, a login id and a flag.
 */
export interface LaunchEvidence {
  readonly at: Instant;
  readonly login?: string;
  readonly fresh: boolean;
}

/** The newest launches kept. Only launches that say something are kept (see {@link withLaunch}), so this is rarely reached. */
export const LAUNCHES_KEPT = 200;

/**
 * The record with one more launch recorded.
 *
 * `earlierConversation` is STICKY: it is set the first time the evidence names a second conversation — a launch that opens a
 * new conversation after any other launch, or a FIRST launch that only continues one (the one before it was recorded) — and
 * nothing ever clears it, eviction included. A launch that changes nothing (the same login as the last one, no new
 * conversation) is not kept: it would only push out evidence that does.
 */
export function withLaunch(record: FerretRecord, launch: LaunchEvidence): FerretRecord {
  const kept = record.launches ?? [];
  const last = kept.at(-1);
  const earlier =
    record.earlierConversation === true || (last === undefined ? !launch.fresh : launch.fresh) ? true : undefined;
  const says = last === undefined || launch.fresh || launch.login !== last.login;
  return {
    ...record,
    launchCount: (record.launchCount ?? 0) + 1,
    ...(says ? { launches: [...kept, launch].slice(-LAUNCHES_KEPT) } : {}),
    ...(earlier === true ? { earlierConversation: true as const } : {}),
  };
}

/**
 * The sign-in the ferret spent over time, from its record: `first` is the login of a launch that started the conversation
 * (`undefined` when the oldest kept launch only continued one: what came before is not established) and `changes` each launch
 * that moved to another login, oldest first. `transcripts` is 2 when the sticky flag says more than one conversation, else 1.
 * A ferret that records no launch is on its current login. `launches` is how many launches have succeeded (all of them, not just
 * the ones kept), the generation a cached figure is checked against.
 */
export function loginTimeline(record: FerretRecord): FerretLoginTimeline {
  const launches = record.launches ?? [];
  // A FORK'S first launch continues the conversation it was copied from, which sets the sticky flag, yet nothing is unread: its
  // `spendFrom` boundary names the copied part and the source ferret counts it. That holds only while the ferret still sits in
  // that very conversation, no kept launch opened a fresh one (else a way back to the first conversation would hide the one in
  // between) and nothing was evicted from the kept launches.
  const onlyTheCopied =
    record.spendFrom !== undefined &&
    record.spendFrom.conversation === record.harnessConversation &&
    launches.length < LAUNCHES_KEPT &&
    !launches.some(launch => launch.fresh);
  const transcripts = record.earlierConversation === true && !onlyTheCopied ? 2 : 1;
  const head = launches[0];
  const count = record.launchCount ?? 0;
  if (head === undefined) return { first: record.login, changes: [], transcripts, launches: count };
  const first = head.fresh ? head.login : undefined;
  const changes: FerretLoginChange[] = [];
  let login = first;
  for (const launch of launches) {
    if (launch.login === login) continue;
    login = launch.login;
    changes.push({ at: launch.at, login });
  }
  return { first, changes, transcripts, launches: count };
}
