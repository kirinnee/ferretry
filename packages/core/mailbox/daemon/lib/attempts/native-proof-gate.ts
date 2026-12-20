import { byRecordedHarness, RECORD_IDENTITY, type TailRecord } from '@ferretry/core-ferrets/contract';
import { type Instant } from '@ferretry/std';
import {
  defaultSendTrackerSettings,
  isOpenSend,
  isRepairableSend,
  judgeWatchedSends,
  type LedgerRecord,
  type ObservedHumanInput,
  type SendEvidence,
  type TranscriptHarness,
} from '../../../contract/index.ts';
import { compatibleProcess } from './process-proof.ts';
import { evidenceClaims, type PermittedEvidence, type ProofGateQuery, type ProofGateResult } from './proof-gate.ts';
import { proofNames } from './proof-names.ts';
import { lastAttempt, type SendEntry } from './rules.ts';

interface NativeGateSnapshot {
  readonly records: readonly TailRecord[];
  readonly entries: readonly SendEntry[];
  readonly consumedRecords: readonly string[];
  readonly wordsUntrusted: number | null;
  readonly aliases: (recordId: string) => readonly string[];
  readonly harness: TranscriptHarness;
  readonly now: Instant;
}

const matches = (
  row: LedgerRecord,
  input: ObservedHumanInput,
  claimed: ReadonlySet<string>,
  slackMs: number,
): boolean => judgeWatchedSends([row], claimed, [input], slackMs).get(row.sendId)?.delivered !== undefined;

/** Native A never substitutes words for a missing native key. Potential native records remain unavailable to Mailbox. */
export function nativeProofGate(query: ProofGateQuery, snapshot: NativeGateSnapshot): ProofGateResult | undefined {
  if (!query.rows.some(row => row.owner === 'tail')) return undefined;
  const slack = defaultSendTrackerSettings.matchSlackMs;
  const records = snapshot.records.filter(record => record.kind === 'user');
  const relations = records.flatMap(record =>
    [...new Set([...snapshot.aliases(record.recordId), ...(record.sent === undefined ? [] : [record.sent.key])])].map(
      key => ({ key, recordId: record.recordId }),
    ),
  );
  const names = proofNames(
    records,
    relations,
    query.inputs.map(input => ({
      id: input.proofKey,
      role: 'user' as const,
      ...(input.channelSendId === undefined ? {} : { data: { channelSendId: input.channelSendId } }),
    })),
  );
  const claimed = evidenceClaims(query.rows);
  for (const key of [...claimed, ...snapshot.consumedRecords]) {
    claimed.add(key);
    const canonical = names.canonical.get(key);
    if (canonical !== undefined) claimed.add(canonical);
  }
  const tailRows = new Map(query.rows.filter(row => row.owner === 'tail').map(row => [row.sendId, row]));
  const potential = snapshot.entries.filter(entry => {
    const last = lastAttempt(entry);
    const key = last?.key ?? (last?.channel === 'mcp-channel' ? entry.sendId : undefined);
    const receipt = key !== undefined && relations.some(relation => relation.key === key);
    return (
      !receipt &&
      last !== undefined &&
      tailRows.has(entry.sendId) &&
      entry.words !== undefined &&
      last.phase !== 'prepared' &&
      last.phase !== 'refused' &&
      last.phase !== 'proven'
    );
  });
  // A keyed native row cannot be borrowed while its ledger receipt is still queued behind the old read.
  const nativeKeys = new Set(
    snapshot.entries.flatMap(entry => {
      if (!tailRows.has(entry.sendId)) return [];
      const last = lastAttempt(entry);
      if (last === undefined || last.phase === 'prepared' || last.phase === 'refused') return [];
      const key = last.key ?? (last.channel === 'mcp-channel' ? entry.sendId : undefined);
      return key === undefined ? [] : [key];
    }),
  );
  for (const relation of relations)
    if (nativeKeys.has(relation.key) || claimed.has(relation.key)) claimed.add(relation.recordId);
  for (const canonical of [...claimed]) for (const alias of names.aliases.get(canonical) ?? []) claimed.add(alias);
  const mailboxRows = query.rows.filter(
    row =>
      row.owner !== 'tail' &&
      row.passive !== true &&
      row.untyped !== true &&
      (isOpenSend(row) || isRepairableSend(row)),
  );
  const inputs: ObservedHumanInput[] = records.flatMap(record => {
    if (
      record.text === undefined ||
      record.at === undefined ||
      record.clipped !== undefined ||
      record.source?.identity === undefined ||
      !RECORD_IDENTITY.test(record.source.identity)
    )
      return [];
    const channel =
      record.sent !== undefined && query.rows.some(row => row.path === 'channel' && row.sendId === record.sent!.key);
    return [
      {
        harness: snapshot.harness,
        text: record.text,
        observedAt: record.at,
        proof: 'normal-user-record',
        proofKey: record.recordId,
        shapeVersion: 1,
        ...(channel ? { channelSendId: record.sent!.key } : {}),
      },
    ];
  });
  const byId = new Map(records.map(record => [record.recordId, record]));
  const reserved = new Set(claimed);
  const unknownClaims = query.rows.filter(row => row.evidence !== undefined && !names.canonical.has(row.evidence.key));
  for (const input of inputs) {
    if (reserved.has(input.proofKey)) continue;
    const record = byId.get(input.proofKey)!;
    const heldByNative = potential.some(entry => {
      const last = lastAttempt(entry)!;
      if (
        !compatibleProcess(last, { at: record.at, processId: record.source?.identity, position: record.source?.offset })
      )
        return false;
      const row = tailRows.get(entry.sendId)!;
      // This is only compatibility, never a native word verdict or an alias. The real outbound text remains available
      // while it claims words; masking supplied the query rows' matching representation.
      return matches(
        {
          ...row,
          path: 'direct',
          fate: 'accepted',
          matchText: row.matchText ?? row.message,
          evidenceNotBefore: last.handedAt,
          passive: undefined,
        },
        input,
        new Set(),
        0,
      );
    });
    const possiblyConsumed = unknownClaims.some(row => {
      const end = row.fateAt;
      if (end !== undefined && Date.parse(input.observedAt) > Date.parse(end)) return false;
      return matches({ ...row, fate: 'accepted' }, input, new Set(), slack);
    });
    if (heldByNative || possiblyConsumed) reserved.add(input.proofKey);
  }
  const ordinary = judgeWatchedSends(mailboxRows, reserved, inputs, slack);
  const delivered = new Map<string, PermittedEvidence | null>();
  for (const row of mailboxRows) {
    const keyed =
      row.path !== 'channel'
        ? undefined
        : records.find(
            record =>
              !claimed.has(record.recordId) &&
              (record.sent?.key === row.sendId || snapshot.aliases(record.recordId).includes(row.sendId)),
          );
    const evidence: SendEvidence | undefined =
      keyed === undefined
        ? ordinary.get(row.sendId)?.delivered
        : {
            key: keyed.recordId,
            harness: snapshot.harness,
            kind: byRecordedHarness(snapshot.harness, {
              claude: () => 'chat.user' as const,
              codex: () => 'response_item' as const,
            }),
            proof: 'normal-user-record',
            observedAt: keyed.at ?? snapshot.now,
            shapeVersion: 1,
            matchedTurn: row.turn ?? row.acceptedTurn,
            tier: 'queue-file-id',
          };
    const canUse = evidence !== undefined && (keyed !== undefined || snapshot.wordsUntrusted === null);
    if (canUse)
      delivered.set(row.sendId, {
        evidence,
        aliases: [...(names.aliases.get(evidence.key) ?? [])].filter(key => key !== evidence.key),
      });
    else if (
      query.inputs.some(input => matches(row, input, claimed, slack)) ||
      inputs.some(input => matches(row, input, claimed, slack))
    )
      delivered.set(row.sendId, null);
  }
  // The old key space is never matched a second time. A permitted positive above names only the canonical record and
  // exact aliases; an unmapped old positive was withheld, never relabelled by comparing its words.
  for (const input of query.inputs) claimed.add(input.proofKey);
  return { claimed, delivered };
}
