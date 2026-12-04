import { agendaTaskKind, agendaTitle } from './agenda-task.ts';
import { type AgendaListSnapshot, type AgendaSnapshot, ResolvedAgendaHeaderSchema } from './agenda.ts';

/** Active and parked items stay complete; every closed item is a header, with no recent-full exception. */
export const agendaListSnapshot = (snapshot: AgendaSnapshot): AgendaListSnapshot => ({
  ...snapshot,
  resolved: snapshot.resolved.map(item => {
    const earlier = [...(item.stages ?? [])].reverse().find(stage => stage.stage !== 'done');
    return ResolvedAgendaHeaderSchema.parse({
      ...item,
      title: agendaTitle(item),
      kind: agendaTaskKind(item),
      projection: 'header',
      lifecycle: 'addressed',
      conversationCount: item.conversationCount ?? item.conversation?.length ?? 0,
      stages: earlier === undefined ? undefined : [earlier],
    });
  }),
});

/**
 * WHAT A COMPRESSED LIST NEVER CARRIES (BREACH, docs/relay-protocol.md §14). An `input` ask's own words can name the
 * secret a paste replaces, how long it is and where it came from, and the same item carries the ferret's own prompt, so
 * compressing the list would put text a ferret chose beside a secret's name and length. A list therefore carries these
 * fixed sentences instead; its facts live in the Vault's own request (the form the owner approves from), and the
 * one-item read keeps the full words.
 */
export const INPUT_LIST_SUBJECT = 'A secure entry is waiting: open it to fill it in';
export const INPUT_LIST_WHY =
  'What it is for, and where it goes, is shown on the input itself when you open it, not in this list.';

/** An item as a list carries it: an `input` ask keeps its place and its state, and says nothing about its target. */
export const listedItem = <Item extends { readonly kind?: string; readonly subject: string; readonly why: string }>(
  item: Item,
): Item => (item.kind === 'input' ? { ...item, subject: INPUT_LIST_SUBJECT, why: INPUT_LIST_WHY } : item);

/** A board as a list read carries it: every active and closed item through {@link listedItem}. */
export const listedBoard = <
  Board extends {
    readonly items: readonly { readonly kind?: string; readonly subject: string; readonly why: string }[];
    readonly resolved: readonly { readonly kind?: string; readonly subject: string; readonly why: string }[];
  },
>(
  board: Board,
): Board => ({ ...board, items: board.items.map(listedItem), resolved: board.resolved.map(listedItem) });
