/**
 * The agenda as Asks really keeps it for the questions about rounds: a raise key names ONE item for good, open or closed, and a second raise under it
 * hands that item back. A question that was closed can so be lost without a word; a double that raises it again would hide that.
 */
import { type AgendaCreate, AgendaCreateSchema } from '@ferretry/core-asks/contract/v2';
import { entryOfKey } from '../../daemon/adapters/asks.ts';
import { RoundsAsks } from '../../daemon/adapters/rounds-asks.ts';
import { parseRoundsEntry, type RoundsQuestion } from '../../daemon/lib/work/rounds-choice.ts';

interface PlayedItem {
  readonly id: string;
  readonly raiseKey: string;
  readonly asked: RoundsQuestion;
  readonly agenda: AgendaCreate['agenda'];
  state: 'open' | 'answered' | 'archived';
  closedAt?: string;
  closeReason?: 'dismissed' | 'superseded';
}

export const roundsAgenda = (hooks: { readonly raising?: () => void; readonly press?: () => boolean } = {}) => {
  const items: PlayedItem[] = [];
  /** What is raised about no one task. */
  const others: Omit<PlayedItem, 'asked'>[] = [];
  const all = () => [...items, ...others];
  const port = {
    raiseAgenda: async (input: unknown, { raiseKey }: { raiseKey: string }) => {
      hooks.raising?.();
      const known = all().find(each => each.raiseKey === raiseKey);
      if (known !== undefined) return known.id;
      const asked = parseRoundsEntry(entryOfKey(raiseKey));
      const id = `A${String(all().length + 1)}`;
      const made = { id, raiseKey, agenda: AgendaCreateSchema.parse(input).agenda, state: 'open' as const };
      if (asked !== undefined) items.push({ ...made, asked });
      else if (raiseKey.startsWith('board.rounds-unread:')) others.push(made);
      else throw new Error(`no question about rounds: ${raiseKey}`);
      return id;
    },
    find: async ({ key, keyPrefix, state }: { key?: string; keyPrefix?: string; state: readonly string[] }) => ({
      rows: all().filter(
        each =>
          (key === undefined || each.raiseKey === key) &&
          each.raiseKey.startsWith(keyPrefix ?? '') &&
          state.includes(each.state),
      ),
      next: null,
    }),
    show: async (id: string) => all().find(each => each.id === id),
    close: async (id: string) => {
      const item = all().find(each => each.id === id);
      if (item?.state === 'open') Object.assign(item, { state: 'archived', closeReason: 'superseded' });
    },
  };
  /** The owner closes it with no pick: "Got it" answers it, a dismissal puts it away. */
  const shut = (id: string, state: 'answered' | 'archived', closedAt: string): void => {
    const item = all().find(each => each.id === id);
    if (item === undefined) throw new Error(`no item ${id}`);
    Object.assign(item, { state, closedAt, ...(state === 'archived' ? { closeReason: 'dismissed' } : {}) });
  };
  return {
    asks: new RoundsAsks(port as never, async () => hooks.press?.() === true),
    items,
    others,
    shut,
    open: () => items.filter(each => each.state === 'open'),
  };
};
