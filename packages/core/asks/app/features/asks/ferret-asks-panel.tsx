/**
 * A FERRET'S OWN OPEN ASKS, above its composer: the asks of the ferret whose chat this is (the slot's `subject`), each
 * with its answer controls. Another ferret's asks are never read here — only this ferret's board is.
 *
 * With the Agenda plugin on, Agenda draws the ferret's asks (its line above the composer and its tab), so this view draws
 * nothing: the owner never sees two copies. It draws nothing too while there is nothing to answer.
 */
import { useAppHook } from '@ferretry/app';
import { AGENDA_PLUGIN, AGENDA_PROVIDES } from './agenda-on.ts';
import { readBoard, type AsksClient } from './asks-api.ts';
import { AsksList } from './asks-list.tsx';
import { useAsks } from './use-asks.ts';

export interface FerretAsksPanelProps {
  readonly client: AsksClient;
  readonly daemon: string | undefined;
  readonly ferret: string;
}

export function FerretAsksPanel({ client, daemon, ferret }: FerretAsksPanelProps) {
  const agendaOn = useAppHook(daemon, AGENDA_PROVIDES, AGENDA_PLUGIN) !== undefined;
  if (agendaOn) return null;
  return <Waiting client={client} ferret={ferret} />;
}

function Waiting({ client, ferret }: { readonly client: AsksClient; readonly ferret: string }) {
  const view = useAsks(
    client,
    async quiet => {
      const read = await readBoard(client, { id: ferret, name: ferret }, { quiet });
      return {
        asks: read.asks,
        unread: read.unreadable === 0 ? [] : [`${String(read.unreadable)} items this app cannot read`],
      };
    },
    ferret,
  );
  // Nothing to answer: the chat is the chat, with no empty box above its composer.
  if (view.read.status === 'ready' && view.read.asks.length === 0 && view.read.unread.length === 0) return null;
  if (view.read.status === 'loading') return null;
  return (
    <section aria-label="Waiting on you" className="max-h-[40vh] min-w-0 overflow-y-auto p-4" data-ferret-asks={ferret}>
      <AsksList asks={ready => ready} empty="" view={view} />
    </section>
  );
}
