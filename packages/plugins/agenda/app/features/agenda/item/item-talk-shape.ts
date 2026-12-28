/**
 * THE TALK OF AN ITEM, as History reads it (`GET /v1/agendas/:id/talk`): what the owner answered and what the ferret wrote after each answer, in order of
 * time. The shapes are the Agenda page's own (marcell): until his contract file stands in `core/asks/contract/v2/item-talk.ts` this half reads them
 * LOOSELY, so a kind it does not know is skipped and never an error, and an entry that is not whole is left out.
 */

/** `GET /v1/agendas/:id/talk` (declared by the plugin's manifest with the page's first piece). */
export const AGENDA_TALK = 'GET /v1/agendas/:id/talk';

export type ItemTalkEntry =
  /** The owner's answer of that round (1-based): drawn with `YourAnswer`, from the round the item carries. */
  | { readonly kind: 'reply'; readonly round: number; readonly held?: true }
  /** What a ferret wrote after reply `round` (0: before the first reply). */
  | {
      readonly kind: 'answer';
      readonly round: number;
      readonly at: string;
      readonly by: string;
      readonly words: string;
    }
  /** The ferret's answer after that reply was not kept. */
  | { readonly kind: 'not-kept'; readonly round: number; readonly by?: string };

export interface ItemTalk {
  readonly entries: readonly ItemTalkEntry[];
  /** How many older entries were cut off the start. */
  readonly left: number;
}

const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** The talk as the daemon answered it, or `undefined` when the body is not a talk at all (a failed read, not an empty one). */
export const parseTalk = (body: unknown): ItemTalk | undefined => {
  if (typeof body !== 'object' || body === null) return undefined;
  const { entries, left } = body as { readonly entries?: unknown; readonly left?: unknown };
  if (!Array.isArray(entries)) return undefined;
  const kept: ItemTalkEntry[] = [];
  for (const each of entries as readonly unknown[]) {
    if (typeof each !== 'object' || each === null) continue;
    const entry = each as Record<string, unknown>;
    const round = count(entry.round);
    if (round === undefined) continue;
    if (entry.kind === 'reply' && round >= 1)
      kept.push(entry.held === true ? { kind: 'reply', round, held: true } : { kind: 'reply', round });
    else if (entry.kind === 'not-kept') {
      const by = text(entry.by);
      kept.push(by === undefined ? { kind: 'not-kept', round } : { kind: 'not-kept', round, by });
    } else if (entry.kind === 'answer') {
      const at = text(entry.at);
      const by = text(entry.by);
      const words = text(entry.words);
      if (at !== undefined && by !== undefined && words !== undefined)
        kept.push({ kind: 'answer', round, at, by, words });
    }
  }
  return { entries: kept, left: count(left) ?? 0 };
};
