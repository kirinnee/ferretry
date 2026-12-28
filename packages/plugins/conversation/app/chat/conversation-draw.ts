/** The ledger and draft share one draw memory: independent polls cannot move an already taken turn. */
import { isSpokenInPlace, placeLedgerRows } from './ledger-placement.ts';
import { currentDraftTurn, type HeldInTurn } from './held-in-turn.ts';
import { type DraftMemory, type HeldDraft, withDraft } from './reply-draft.ts';
import { type SendAnchors, isHeldByHarness } from './send-anchors.ts';
import { EMPTY_SEND_VIEW, type SendViewState } from './send-dismissals.ts';
import { foldLedgerSendRecords, type LedgerSendRecord } from './send-ledger.ts';
import type { TranscriptEntry } from './transcript-entries.ts';

interface SendDrawNote {
  /** Chosen once: at direct acceptance, or at a held send's take-up. */
  readonly before?: ReadonlySet<string>;
  /** A pending send's first boundary is remembered even while it still trails an older pending send. */
  readonly pending?: true;
  readonly taken?: true;
  /** Taken because the ferret was typing it right then, drawn where it was said: a refusal (busy) can still take it back. */
  readonly inPlace?: true;
  /** The turn the send was held in, remembered at its first sight pending; `null` when that was not known. */
  readonly heldIn?: string | null;
}

export interface ConversationDrawMemory {
  /** Active boundaries, projected from sends, for drawing and content-free reload persistence. */
  readonly anchors: SendAnchors;
  readonly sends: ReadonlyMap<string, SendDrawNote>;
  readonly drafts: DraftMemory;
  /** The last transcript snapshot, before this read's newly arriving rows. */
  readonly before?: ReadonlySet<string>;
  readonly echoed?: ReadonlySet<string>;
}

export const emptyDrawMemory = (anchors: SendAnchors = new Map()): ConversationDrawMemory => ({
  anchors,
  sends: new Map([...anchors].map(([id, before]) => [id, { before, taken: true }])),
  drafts: new Map(),
});

export const drawConversation = (
  entries: readonly TranscriptEntry[],
  records: readonly LedgerSendRecord[],
  draft: HeldDraft | null,
  memory: ConversationDrawMemory,
  now: number,
  view: SendViewState = EMPTY_SEND_VIEW,
  /** The stream's clock, which an ended draft's time is on. */
  heard = now,
): { readonly entries: readonly TranscriptEntry[]; readonly memory: ConversationDrawMemory } => {
  const sends = new Map(memory.sends);
  const ordered = [...foldLedgerSendRecords(records)].reverse();
  // The draft memory holds DRAWN ids (a delivered own send wears its echo as `send:<id>`), so the turn a held send
  // was held in is judged against the drawn rows, never the raw transcript.
  const shown = placeLedgerRows(entries, records, now, view, memory.anchors);
  let pendingBefore = false;
  // A direct send of the person's own (not held, not spoken in place) opens a turn that may not be echoed yet.
  let openerBefore = false;
  for (const record of ordered) {
    if (record.withdrawn === true || !['accepted', 'queued', 'delivered'].includes(record.fate)) continue;
    if (memory.echoed?.has(record.sendId)) continue;
    const was = sends.get(record.sendId);
    // A spoken send drawn where it was said that the ferret then refused (busy) is a WAIT again: it goes back to trailing
    // everything the ferret writes meanwhile, and its old boundary is let go, so it never stands above that work.
    const refused =
      was?.taken === true && was.inPlace === true && record.fate !== 'delivered' && isHeldByHarness(record);
    if (was?.taken === true && !refused) continue;
    const known = refused ? undefined : was;
    const pending = record.fate === 'accepted' || record.fate === 'queued';
    const direct = record.fate === 'accepted' && !isHeldByHarness(record);
    const delivered = record.fate === 'delivered' && record.evidence !== undefined && known?.pending === true;
    const inPlace = isSpokenInPlace(record) && direct && !pendingBefore;
    const taken = inPlace || delivered;
    // Capture a direct send's boundary on FIRST observation, even when it must still trail an older pending send.
    // Delivery activates that same boundary; it never substitutes the newer transcript snapshot for it.
    const before =
      known?.before ?? (direct || taken ? (memory.before ?? new Set(entries.map(entry => entry.id))) : undefined);
    // `null` is a recorded "unknown": it is never looked up again, or a later draft would stand in for the turn.
    const heldIn =
      known?.heldIn !== undefined
        ? known.heldIn
        : pending
          ? openerBefore
            ? null
            : (currentDraftTurn(shown, memory.drafts) ?? null)
          : undefined;
    sends.set(record.sendId, {
      ...(before === undefined ? {} : { before }),
      ...(heldIn === undefined ? {} : { heldIn }),
      ...(pending ? { pending: true } : {}),
      ...(taken ? { taken: true } : {}),
      ...(inPlace ? { inPlace: true } : {}),
    });
    if (pending && !taken) pendingBefore = true;
    if (!isHeldByHarness(record) && !isSpokenInPlace(record)) openerBefore = true;
  }
  const active = (notes: ReadonlyMap<string, SendDrawNote>): SendAnchors =>
    new Map(
      [...notes].flatMap(([id, note]) =>
        note.taken === true && note.before !== undefined ? [[id, note.before] as const] : [],
      ),
    );
  const anchors = active(sends);
  const heldIn: HeldInTurn = new Map(
    [...sends].flatMap(([id, note]) => (note.heldIn === undefined ? [] : [[id, note.heldIn] as const])),
  );
  const drawn = withDraft(
    placeLedgerRows(entries, records, now, view, anchors),
    draft,
    memory.drafts,
    heard,
    anchors,
    heldIn,
  );
  const echoed = new Set(memory.echoed);
  for (const entry of drawn.entries) if (entry.send !== undefined) echoed.add(entry.send.sendId);
  for (const note of drawn.memory.values())
    if (
      note.sendId !== undefined &&
      note.takenAfter !== undefined &&
      !echoed.has(note.sendId) &&
      sends.get(note.sendId)?.taken !== true
    )
      sends.set(note.sendId, { before: note.takenAfter, taken: true });
  for (const sendId of echoed) sends.delete(sendId);
  const kept = new Map([...sends].slice(-128));
  const nextAnchors = active(kept);
  const unchanged =
    nextAnchors.size === memory.anchors.size &&
    [...nextAnchors].every(([id, before]) => memory.anchors.get(id) === before);
  return {
    entries: drawn.entries,
    memory: {
      anchors: unchanged ? memory.anchors : nextAnchors,
      sends: kept,
      drafts: drawn.memory,
      echoed: new Set([...echoed].filter(id => records.some(record => record.sendId === id))),
      ...(memory.before !== undefined || entries.length > 0 || records.length > 0
        ? {
            before: new Set([
              ...entries.map(entry => entry.id),
              ...drawn.entries
                .filter(entry => entry.kind !== 'ledger' && !entry.id.startsWith('draft:'))
                .map(entry => entry.id),
            ]),
          }
        : {}),
    },
  };
};
