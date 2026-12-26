import type { LedgerRecord, SendEvidence, SendNoticeOwed, SendSettlement } from '../../../contract/index.ts';
import { lastAttempt, stateOf, type SendEntry } from './rules.ts';

interface FateProjectionDeps {
  readonly row: () => Promise<LedgerRecord | undefined>;
  readonly settle: (patch: SendSettlement) => Promise<LedgerRecord | undefined>;
  /** Built from the ledger's consumed canonical record, never from a fresh text match. */
  readonly evidence: (entry: SendEntry, row: LedgerRecord) => Promise<SendEvidence>;
  readonly aliases: (recordId: string) => Promise<readonly string[]>;
  readonly received: () => void;
  readonly broken: () => void;
  /** Existing failure notifier dedupes a replay under this original sender/send pair. */
  readonly notify: (sender: string, sendId: string, row: LedgerRecord) => Promise<void>;
  /** The correction of an earlier failure notice, when the send did arrive; silent for a sender that was never told. */
  readonly arrived: (sender: string, sendId: string, row: LedgerRecord) => Promise<void>;
  readonly returnRefused: () => Promise<boolean>;
  /** A positive remote-host fact: a zero-byte refusal cannot return to this machine's pane. */
  readonly remoteRefused?: () => Promise<boolean>;
}

/** Who hears of a peer send's fate, and under which message id: every member of a combined turn, else its one sender. */
const audienceOf = (row: LedgerRecord): readonly SendNoticeOwed[] =>
  row.senderKind !== 'agent'
    ? []
    : row.batch !== undefined && row.batch.length > 0
      ? row.batch.map(member => ({ from: member.from, sendId: member.queueId }))
      : row.from === undefined
        ? []
        : [{ from: row.from, sendId: row.sendId }];

/** Pays what the row still owes under the fate it has, and stops when a late proof ended a failure's debt meanwhile. */
async function payNotices(
  row: LedgerRecord,
  deps: Pick<FateProjectionDeps, 'row' | 'settle'>,
  send: (member: SendNoticeOwed, row: LedgerRecord) => Promise<void>,
): Promise<void> {
  const fate = row.fate;
  const current = async (): Promise<LedgerRecord | undefined> => {
    const latest = await deps.row();
    if (latest?.fate === fate) return latest;
    if (latest?.fate === 'delivered') return undefined;
    throw new Error('the Tail failure notice lost its public row');
  };
  for (const member of row.noticesOwed ?? []) {
    // Recheck after every await: a late proof cancels any not-yet-sent failure notice.
    const before = await current();
    if (before === undefined) return;
    if (!before.noticesOwed?.some(owed => owed.from === member.from && owed.sendId === member.sendId)) continue;
    await send(member, before);
    const after = await current();
    if (after === undefined) return;
    const remaining =
      after.noticesOwed?.filter(owed => owed.from !== member.from || owed.sendId !== member.sendId) ?? [];
    const next = await deps.settle({ noticesOwed: remaining.length === 0 ? undefined : remaining });
    if (next === undefined) throw new Error('the Tail failure notice could not be acknowledged');
  }
}

/** Applies only an already committed attempt fate. No physical send or negative inference is made here. */
export async function projectAttemptFate(entry: SendEntry, deps: FateProjectionDeps): Promise<boolean> {
  const state = stateOf(entry);
  if (state !== 'proven' && state !== 'unconfirmed' && state !== 'refused') return false;
  let row = await deps.row();
  if (row === undefined) throw new Error('the accepted Tail send is missing from its public ledger');
  if (row.owner !== 'tail') {
    if (state === 'refused' && row.owner === 'mailbox') return true;
    throw new Error('an uncertain or proven Tail attempt cannot change transport owners');
  }
  if (row.fate === 'withdrawn' || (row.fate === 'cancelled' && state !== 'proven')) return true;
  const remoteRefused = state === 'refused' && (await deps.remoteRefused?.()) === true;
  if (state === 'refused' && !remoteRefused) return await deps.returnRefused();
  const last = lastAttempt(entry)!;
  if (state === 'proven') {
    if (last.recordId === undefined) throw new Error('a proven Tail send has no canonical consumed record');
    const aliases = [...new Set([...(row.evidenceAliases ?? []), ...(await deps.aliases(last.recordId))])];
    if (row.fate !== 'delivered') {
      // Final before, so its senders may have been told it could not be confirmed: the correction is owed with the fate.
      const corrected = row.fate === 'unaccounted' || row.fate === 'timed_out' ? audienceOf(row) : [];
      const evidence = await deps.evidence(entry, row);
      if (evidence.key !== last.recordId) throw new Error('the projected proof is not the consumed canonical record');
      const next = await deps.settle({
        fate: 'delivered',
        fateAt: String(last.at),
        evidence,
        ...(aliases.length === 0 ? {} : { evidenceAliases: aliases }),
        deadlineAt: undefined,
        unaccountedReason: undefined,
        retryable: undefined,
        cancelEffect: undefined,
        noticesOwed: corrected.length === 0 ? undefined : corrected,
        untyped: undefined,
        typedNotSent: undefined,
      });
      if (next?.fate !== 'delivered') throw new Error('the proven Tail fate could not be published');
      row = next;
    } else if (row.evidence?.key !== last.recordId) {
      throw new Error('a delivered Tail row cites a different consumed record');
    } else if (aliases.length > (row.evidenceAliases?.length ?? 0)) {
      if ((await deps.settle({ evidenceAliases: aliases })) === undefined)
        throw new Error('the consumed Tail proof aliases could not be published');
    }
    if (last.channel === 'mcp-channel') deps.received();
    await payNotices(row, deps, async (member, now) => await deps.arrived(member.from, member.sendId, now));
    return true;
  }
  // A newer positive proof may already have repaired the public row while this older debt was being read.
  if (row.fate === 'delivered') return true;
  const failedFate = remoteRefused ? 'timed_out' : 'unaccounted';
  if (row.fate !== failedFate) {
    const audience = audienceOf(row);
    const next = await deps.settle({
      fate: failedFate,
      fateAt: String(last.at),
      unaccountedReason: remoteRefused ? undefined : 'timeout',
      retryable: remoteRefused,
      deadlineAt: undefined,
      stuckAt: undefined,
      noticesOwed: audience.length === 0 ? undefined : audience,
    });
    if (next?.fate !== failedFate) throw new Error('the failed Tail fate could not be published');
    row = next;
  }
  if (!remoteRefused && last.channel === 'mcp-channel') deps.broken();
  await payNotices(row, deps, async (member, now) => await deps.notify(member.from, member.sendId, now));
  return true;
}
