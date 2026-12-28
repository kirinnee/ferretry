/**
 * The `home.needs` panel `home-needs`: the ferrets that ask the owner something, and the machine's own waiting notices, as
 * lines of a computer's first page. It reads the SAME two lists the Needs you panel keeps (items and Requests, one store
 * per device) and ADDS NO CALL to the page: it asks for a list only when nobody has read it yet (a read that is out is joined)
 * and never reads the ferret names itself. A ferret is called what Ferrets' own list calls it (that list is read once on the page
 * and hands its titles over), and "A ferret asks you" until it has: never the raw id. It walks further pages only when the first
 * drew nothing and more wait (the nav badge's bound), because "nothing needs you" must not hide an older question on page two.
 *
 * A Request that opens a card on top is Asks' own line on this page, so it is left out here; every other one (a command to allow, a paid
 * call, a move the Warden proposes, a GitHub account that is signed out) is said here or nowhere.
 */

import type { PanelProps } from '@ferretry/kernel/manifest';
import { Bell, CircleHelp } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { agendaAskPath } from '../../contract/wire.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { BADGE_WALK_PAGES } from '../lib/agenda-nav-badge.ts';
import { knownFerretName } from '../lib/ferret-names.ts';
import { type HomeNeedLine, homeNeedLines, homeNeedsAnswer } from '../lib/home-needs.ts';
import { readWaiting, retainWaiting, type WaitingLists, waitingIn, walkWaiting } from '../lib/waiting-lists.ts';
import {
  Button,
  daemonHomeHref,
  isOfNow,
  NeedLine,
  useAnswersSince,
  useNeeds,
  useNeedsAnswers,
  useRequestCardAsks,
  useRouter,
  useSlotPanelUsable,
} from '../shell.ts';

export const HOME_NEEDS_ID = 'agenda.home-needs';

/** Asks' own place on the page: it draws the Requests that open a card. */
const CARDS_ID = 'asks.home-needs';

function HomeNeeds({ runtime }: { readonly runtime: AgendaRuntime }) {
  const { navigate } = useRouter();
  const { store, names: held, client, connection } = runtime;
  const daemon = connection.daemonId;
  const list = useSyncExternalStore(
    store.subscribe,
    () => waitingIn(store, daemon),
    () => waitingIn(store, daemon),
  );
  const names = useSyncExternalStore(held.subscribe, held.getSnapshot, held.getSnapshot);
  // The store outlives the page: what it kept from an earlier visit is not "now". An answer of now (`useAnswersSince`) counts; an older
  // one is read again first, and the page hears "reading" with the lines until it is in. A read that is already out is joined only when
  // it left late enough; otherwise one more follows it.
  const since = useAnswersSince();
  const fresh = isOfNow(list.readAt, since);
  useEffect(() => retainWaiting(store, daemon), [store, daemon]);
  useEffect(() => {
    void readWaiting(store, daemon, client, since, readAt => !isOfNow(readAt, since)).catch(() => undefined);
  }, [store, daemon, client, since]);
  // While Asks has not said which Requests have a card, a Request is not drawn: it would come here and go again a moment later.
  const cards = useRequestCardAsks(daemon);
  const said = useNeedsAnswers();
  const cardsUnknown = said.has(CARDS_ID) && said.get(CARDS_ID) === undefined;
  const uncarded = useMemo(
    () => (cardsUnknown ? [] : list.requests.filter(row => !cards.has(row.id))),
    [cardsUnknown, list.requests, cards],
  );
  const home = daemonHomeHref(runtime.connection.daemonId);
  // Logins draws its own line for a login that needs signing in, when its panel is on this page and can run on this machine.
  const loginsDraws = useSlotPanelUsable(daemon, 'home.needs', 'logins', 'signed-out');
  const wardenDraws = useSlotPanelUsable(daemon, 'home.needs', 'warden', 'warden-needs');
  const lines = useMemo<readonly HomeNeedLine[]>(
    () =>
      homeNeedLines([...list.items, ...uncarded], ferret => knownFerretName(names, ferret), {
        loginsDraws,
        wardenDraws,
        cut: typeof list.next === 'string',
      }),
    [list.items, uncarded, list.next, names, loginsDraws, wardenDraws],
  );
  // Nothing drawn and more pages behind: look a little further (the badge's bound) before anyone says "nothing". One walk at a time.
  // A list read again from page one (its cursor may be the same) is a NEW list to walk: `read` is what the last walk ended on.
  const walking = useRef<{ running: boolean; read?: WaitingLists['read'] }>({ running: false });
  const [, finished] = useState(0);
  const pending = !list.held && !list.failed && lines.length === 0 && typeof list.next === 'string';
  const [items, requests] = list.read;
  const walked = walking.current.read?.[0] === items && walking.current.read[1] === requests;
  const settled = pending && !walking.current.running && walked;
  useEffect(() => {
    const walk = walking.current;
    if (!pending || walk.running || (walk.read?.[0] === items && walk.read[1] === requests)) return;
    walk.running = true;
    void walkWaiting(store, daemon, client, BADGE_WALK_PAGES)
      .catch(() => undefined)
      .then(() => {
        walk.running = false;
        walk.read = waitingIn(store, daemon).read;
        finished(count => count + 1);
      });
  }, [pending, items, requests, store, daemon, client]);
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
  useNeeds(HOME_NEEDS_ID, homeNeedsAnswer(list, shown.length, walkState, fresh && !cardsUnknown));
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
