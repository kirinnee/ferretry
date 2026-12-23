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
import type { AskRow } from '../../contract/index.ts';
import { agendaAskPath } from '../../contract/wire.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { ME_QUERY } from '../lib/ask-find.ts';
import { BADGE_WALK_PAGES } from '../lib/agenda-nav-badge.ts';
import { knownFerretName } from '../lib/ferret-names.ts';
import { type HomeNeedLine, homeNeedLines, isWardenFerretNotice, homeNeedsAnswer } from '../lib/home-needs.ts';
import {
  answeredNow,
  Button,
  daemonHomeHref,
  NeedLine,
  useNeeds,
  useNeedsAnswers,
  useReturnedAt,
  useRouter,
  useSlotPanelUsable,
} from '../shell.ts';

export const HOME_NEEDS_ID = 'agenda.home-needs';
/** Where Warden says what its lines are about. */
const WARDEN_NEEDS_ID = 'warden.warden-needs';
const NO_FERRETS: readonly string[] = [];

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
  // The store outlives the page: what it kept from an earlier visit is not "now". An answer read within a few seconds of this visit
  // (or of the computer / tab coming back) counts; an older one is read again first (`read` joins a read that is already out) and the
  // page hears "reading" with the lines until it is in.
  const returnedAt = useReturnedAt();
  const fresh = answeredNow(list.readAt, returnedAt);
  useEffect(() => store.retain(daemon, ME_QUERY), [store, daemon]);
  useEffect(() => {
    if (!answeredNow(store.list(daemon, ME_QUERY).readAt, returnedAt))
      void store.read(daemon, client, ME_QUERY).catch(() => undefined);
  }, [store, daemon, client, returnedAt]);
  const home = daemonHomeHref(runtime.connection.daemonId);
  // Logins draws its own line for a login that needs signing in, when its panel is on this page and can run on this machine.
  const loginsDraws = useSlotPanelUsable(daemon, 'home.needs', 'logins', 'signed-out');
  // Warden says which ferrets its own lines are about; its notice about any other ferret is a line here. Until it has said so, such a
  // notice waits (it may be a second copy) and this half is not sure of having drawn everything.
  const answers = useNeedsAnswers();
  const warden = answers.get(WARDEN_NEEDS_ID);
  const wardenPending =
    answers.has(WARDEN_NEEDS_ID) &&
    (warden === undefined || (typeof warden === 'object' && warden.reading === true && warden.failed === undefined));
  const wardenAbout = typeof warden === 'object' ? (warden.about ?? NO_FERRETS).join(' ') : '';
  const waitsForWarden = wardenPending && list.rows.some(isWardenFerretNotice);
  const lines = useMemo<readonly HomeNeedLine[]>(
    () =>
      list.held
        ? []
        : homeNeedLines(
            waitsForWarden ? list.rows.filter(row => !isWardenFerretNotice(row)) : list.rows,
            ferret => knownFerretName(names, ferret),
            { loginsDraws, wardenAbout: new Set(wardenAbout.split(' ')) },
          ),
    [list.held, list.rows, names, loginsDraws, waitsForWarden, wardenAbout],
  );
  // Nothing drawn and more pages behind: look a little further (the badge's bound) before anyone says "nothing". One walk at a time.
  // The list read again from page one (its cursor may be the same) is a NEW list to walk: `rows` is what the last walk ended on.
  const walking = useRef<{ running: boolean; rows?: readonly AskRow[] }>({ running: false });
  const [, finished] = useState(0);
  const pending = !list.held && !list.failed && lines.length === 0 && typeof list.next === 'string';
  const settled = pending && !walking.current.running && walking.current.rows === list.rows;
  useEffect(() => {
    const walk = walking.current;
    if (!pending || walk.running || walk.rows === list.rows) return;
    walk.running = true;
    void store
      .walk(daemon, client, ME_QUERY, BADGE_WALK_PAGES)
      .catch(() => undefined)
      .then(() => {
        walk.running = false;
        walk.rows = store.list(daemon, ME_QUERY).rows;
        finished(count => count + 1);
      });
  }, [pending, list.rows, store, daemon, client]);
  // What the last walk found stays on screen, as an old answer, until the new walk ends (the page one that was read again holds only
  // the first 25).
  const kept = useRef<readonly HomeNeedLine[]>([]);
  const keptShown = pending && !settled && lines.length === 0 && kept.current.length > 0;
  const shown = keptShown ? kept.current : lines;
  useEffect(() => {
    if (lines.length > 0) kept.current = lines;
    else if (!pending || settled) kept.current = [];
  });
  const walkState = !pending ? 'idle' : keptShown || walking.current.running ? 'running' : settled ? 'done' : 'idle';
  useNeeds(HOME_NEEDS_ID, homeNeedsAnswer(list, shown.length, walkState, fresh && !waitsForWarden));
  return (
    <>
      {shown.map(line => (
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
