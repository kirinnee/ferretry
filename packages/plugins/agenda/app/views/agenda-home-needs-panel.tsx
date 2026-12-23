/**
 * The `home.needs` panel `home-needs`: the ferrets that ask the owner something, and the machine's own waiting notices, as
 * lines of a computer's first page. It reads the SAME list the Needs you panel and the nav badge keep (`ME_QUERY`, one store
 * per device) and ADDS NO REQUEST to the page: it asks for the list only when nobody has read it yet (a read that is out is joined)
 * and never reads the ferret names itself. A ferret is called what Ferrets' own list calls it (that list is read once on the page
 * and hands its titles over), and "A ferret asks you" until it has: never the raw id. It walks further pages only when the first
 * drew nothing and more wait (the nav badge's bound), because "nothing needs you" must not hide an older question on page two.
 */

import type { PanelProps } from '@ferretry/kernel/manifest';
import { Bell, CircleHelp } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { agendaAskPath } from '../../contract/wire.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { ME_QUERY } from '../lib/ask-find.ts';
import { BADGE_WALK_PAGES } from '../lib/agenda-nav-badge.ts';
import { knownFerretName } from '../lib/ferret-names.ts';
import { type HomeNeedLine, homeNeedLines, homeNeedsAnswer } from '../lib/home-needs.ts';
import { Button, daemonHomeHref, NeedLine, useNeeds, useRouter, useSlotPanelUsable } from '../shell.ts';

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
  // Logins draws its own line for a login that needs signing in, when its panel is on this page and can run on this machine.
  const loginsDraws = useSlotPanelUsable(daemon, 'home.needs', 'logins', 'signed-out');
  const lines = useMemo<readonly HomeNeedLine[]>(
    () => (list.held ? [] : homeNeedLines(list.rows, ferret => knownFerretName(names, ferret), { loginsDraws })),
    [list.held, list.rows, names, loginsDraws],
  );
  // Nothing drawn and more pages behind: look a little further (the badge's bound) before anyone says "nothing". One walk at a time,
  // and none again for the cursor a finished walk stopped at.
  const walking = useRef<{ running: boolean; from?: string; to?: string | null }>({ running: false });
  const [, finished] = useState(0);
  const pending = !list.held && lines.length === 0 && typeof list.next === 'string' ? list.next : undefined;
  useEffect(() => {
    const walk = walking.current;
    if (pending === undefined || walk.running || pending === walk.from || pending === walk.to) return;
    walk.running = true;
    walk.from = pending;
    void store
      .walk(daemon, client, ME_QUERY, BADGE_WALK_PAGES)
      .catch(() => undefined)
      .then(() => {
        walk.running = false;
        walk.to = store.list(daemon, ME_QUERY).next ?? null;
        finished(count => count + 1);
      });
  }, [pending, store, daemon, client]);
  useNeeds(
    HOME_NEEDS_ID,
    homeNeedsAnswer(list, lines.length, pending !== undefined && pending === walking.current.to ? 'done' : 'idle'),
  );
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
