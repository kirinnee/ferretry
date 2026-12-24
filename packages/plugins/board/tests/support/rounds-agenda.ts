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
}

export const roundsAgenda = (hooks: { readonly raising?: () => void } = {}) => {
  const items: PlayedItem[] = [];
  const port = {
    raiseAgenda: async (input: unknown, { raiseKey }: { raiseKey: string }) => {
      hooks.raising?.();
      const known = items.find(each => each.raiseKey === raiseKey);
      if (known !== undefined) return known.id;
      const asked = parseRoundsEntry(entryOfKey(raiseKey));
      if (asked === undefined) throw new Error(`no question about rounds: ${raiseKey}`);
      const id = `A${String(items.length + 1)}`;
      items.push({ id, raiseKey, asked, agenda: AgendaCreateSchema.parse(input).agenda, state: 'open' });
      return id;
    },
    find: async ({ keyPrefix, state }: { keyPrefix: string; state: readonly string[] }) => ({
      rows: items.filter(each => each.raiseKey.startsWith(keyPrefix) && state.includes(each.state)),
      next: null,
    }),
    show: async (id: string) => items.find(each => each.id === id),
    close: async (id: string) => {
      const item = items.find(each => each.id === id);
      if (item?.state === 'open') item.state = 'archived';
    },
  };
  return { asks: new RoundsAsks(port as never), items, open: () => items.filter(each => each.state === 'open') };
};
