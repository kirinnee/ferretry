/**
 * The `home.needs` panel `home-needs`: the ferrets that ask the owner something, and the machine's own waiting notices, as
 * lines of a computer's first page. It reads the SAME list the Needs you panel and the nav badge keep (`ME_QUERY`, one store
 * per device) and ADDS NO REQUEST to the page: it asks for the list only when nobody has read it yet (a read that is out is joined),
 * never walks further pages, and never reads the ferret names itself (it draws the names another panel read, and the callsign
 * until they arrive).
 */

import type { PanelProps } from '@ferretry/kernel/manifest';
import { Bell, CircleHelp } from 'lucide-react';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { agendaAskPath } from '../../contract/wire.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { ME_QUERY } from '../lib/ask-find.ts';
import { ferretLabel } from '../lib/ferret-names.ts';
import { type HomeNeedLine, homeNeedLines, homeNeedsAnswer } from '../lib/home-needs.ts';
import { Button, daemonHomeHref, NeedLine, useNeeds, useRouter } from '../shell.ts';

export const HOME_NEEDS_ID = 'agenda.home-needs';

function HomeNeeds({ runtime }: { readonly runtime: AgendaRuntime }) {
  const { navigate } = useRouter();
  const { store, names: held, client, connection } = runtime;
  const daemon = connection.daemonId;
  const list = useSyncExternalStore(
    store.subscribe,
    () => store.list(daemon, ME_QUERY),
    () => store.list(daemon, ME_QUERY),
  );
  const names = useSyncExternalStore(held.subscribe, held.getSnapshot, held.getSnapshot);
  useEffect(() => {
    const release = store.retain(daemon, ME_QUERY);
    const now = store.list(daemon, ME_QUERY);
    // Only when nobody has read the list live yet; `read` joins a read that is already out.
    if (now.held || now.next === undefined) void store.read(daemon, client, ME_QUERY).catch(() => undefined);
    return release;
  }, [store, daemon, client]);
  const home = daemonHomeHref(runtime.connection.daemonId);
  const lines = useMemo<readonly HomeNeedLine[]>(
    () =>
      list.held
        ? []
        : homeNeedLines(list.rows, ferret => {
            const known = names.get(ferret);
            return known?.task ?? ferretLabel(names, ferret) ?? ferret;
          }),
    [list.held, list.rows, names],
  );
  useNeeds(HOME_NEEDS_ID, homeNeedsAnswer(list, lines.length));
  return (
    <>
      {lines.map(line => (
        <NeedLine
          icon={line.tone === 'quiet' ? <Bell size={17} /> : <CircleHelp size={17} />}
          key={line.key}
          title={line.title}
          tone={line.tone}
          why={line.why}
        >
          <Button
            onClick={() =>
              navigate(`${home}${line.to.kind === 'ask' ? agendaAskPath(line.to.ferret, line.to.ask) : '/agenda'}`)
            }
          >
            {line.act}
          </Button>
        </NeedLine>
      ))}
    </>
  );
}

export const createAgendaHomeNeedsPanel = (runtime: AgendaRuntime) =>
  function AgendaHomeNeedsPanel(_props: PanelProps) {
    return <HomeNeeds runtime={runtime} />;
  };
