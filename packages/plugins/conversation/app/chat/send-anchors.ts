/** Send placement is an event boundary, never a comparison of the send and harness clocks. */
import { localKey, RECORD_FORMAT } from '@ferretry/app';
import type { LedgerSendRecord } from './send-ledger.ts';
import type { TranscriptEntry } from './transcript-entries.ts';

export type SendAnchors = ReadonlyMap<string, ReadonlySet<string>>;

const HELD_PATHS: ReadonlySet<string> = new Set(['native-inline', 'native-file', 'revive', 'revive-queue']);

/** Held sends trail until a delivery event or a new reply draft proves take-up. */
export const isHeldByHarness = (record: LedgerSendRecord): boolean =>
  record.fate !== 'delivered' &&
  (record.fate === 'queued' ||
    record.held === true ||
    record.typedNotSent === true ||
    (record.outbox?.phase !== undefined && record.outbox.phase !== 'sent') ||
    record.outbox?.refused === true ||
    (record.queue?.state === 'queued' && record.queue.waitReason !== undefined) ||
    (record.path !== undefined && HELD_PATHS.has(record.path)));

/** Last surviving row of a captured boundary. Loading older history never changes that boundary. */
const sendAnchorSlot = (entries: readonly TranscriptEntry[], before: ReadonlySet<string>): number => {
  const last = entries.findLastIndex(entry => before.has(entry.id));
  return last === -1 && before.size > 0 ? entries.length : last + 1;
};

/** Put a taken send back at its one boundary, including while the browser still reads its fate as held. */
export const anchorSendRow = (
  entries: readonly TranscriptEntry[],
  sendId: string,
  before: ReadonlySet<string>,
): readonly TranscriptEntry[] => {
  const row = entries.find(entry => entry.ledger?.sendId === sendId);
  if (row === undefined) return entries; // The transcript echo already owns its place.
  const rest = entries.filter(entry => entry !== row);
  const slot = sendAnchorSlot(rest, before);
  return [...rest.slice(0, slot), row, ...rest.slice(slot)];
};

/** A bounded, content-free snapshot survives reloads on this device. No fate is stored or inferred here. */
const SEND_ANCHORS_KEY = localKey('conversation', 'send-anchors');
const LIMIT = 128;
interface AnchorStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const browserStorage = (): AnchorStorage | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/** Storage refusal is ordinary: the current draw still keeps its memory. */
export const readSendAnchors = (scope: string, storage = browserStorage()): SendAnchors => {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(`${SEND_ANCHORS_KEY}:${scope}`) ?? 'null');
    if (
      raw === null ||
      typeof raw !== 'object' ||
      !('format' in raw) ||
      raw.format !== RECORD_FORMAT ||
      !('anchors' in raw) ||
      !Array.isArray(raw.anchors)
    )
      return new Map();
    return new Map(
      raw.anchors.slice(-LIMIT).flatMap((item: unknown) => {
        if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== 'string' || !Array.isArray(item[1]))
          return [];
        if (!item[1].every((id: unknown) => typeof id === 'string')) return [];
        return [[item[0], new Set<string>(item[1])] as const];
      }),
    );
  } catch {
    return new Map();
  }
};

export const writeSendAnchors = (scope: string, anchors: SendAnchors, storage = browserStorage()): void => {
  try {
    // No record is created for a ferret that has nothing to remember; an existing one is still cleared.
    if (anchors.size === 0 && storage?.getItem(`${SEND_ANCHORS_KEY}:${scope}`) == null) return;
    storage?.setItem(
      `${SEND_ANCHORS_KEY}:${scope}`,
      JSON.stringify({
        format: RECORD_FORMAT,
        anchors: [...anchors].slice(-LIMIT).map(([id, before]) => [id, [...before]]),
      }),
    );
  } catch {
    /* Denied storage leaves this draw's memory intact. */
  }
};
