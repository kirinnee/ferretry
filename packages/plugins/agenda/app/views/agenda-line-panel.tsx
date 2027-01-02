/**
 * The `conversation.above-composer` panel `ferret-agenda-line`: THE AGENDA NUMBER of the ferret whose chat this is (the slot's `subject`).
 * It stands in the row under the message box (`data-dock-place="agenda"`, drawn by the composer at the right end of the readouts' row):
 * a tray icon and the number of items that need the owner (`chipCount`, with a `+` when the list is cut), a dot on it while a new answer
 * waits, and its spoken name says it all ("Agenda, 5 wait for you, 1 new answer"). A press opens this ferret's LIST upward out of the box's
 * foot, over the messages (`features/agenda/agenda-drawer.tsx`); Escape or a press beside closes it and the focus goes back to the button.
 *
 * The number is the ferret's own: it stays while ONE open item of this ferret exists, whether or not it works in agenda mode (an item
 * stays until it is answered), and it is not drawn at 0. Where the chat has no such place (an item's own box) there is no number. The
 * panel itself draws only a zero-size anchor, so the slot pays no gap for it (`.fy-panel:has(> [data-dock-anchor]:only-child)`).
 *
 * While EXACTLY ONE item needs the owner and it takes one to three plain answers, its question stands right on the box too, in the chat's place for it, and
 * what is typed is then the reply to it (`features/agenda/chat-answers.tsx`). An item he closed on this device neither stands there nor opens by itself
 * (`lib/closed-items.ts`): with nothing of it on the screen, the box is a plain message box.
 */

import type { PanelProps } from '@ferretry/kernel/manifest';
import { harnessCardShowsAsk } from '@ferretry/core-asks/contract/v2';
import { Inbox } from 'lucide-react';
import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import type { AskRow } from '../../contract/index.ts';
import { AgendaDrawer } from '../features/agenda/agenda-drawer.tsx';
import { AnsweredInChat } from '../components/answered-line.tsx';
import { ChatAnswers, type ItemAtBox } from '../features/agenda/chat-answers.tsx';
import { ChatSubject } from '../features/agenda/chat-subject.tsx';
import { FerretEnd } from '../features/agenda/ferret-end.tsx';
import { useAskList } from '../hooks/use-ask-list.ts';
import { useFirstItem } from '../hooks/use-first-item.ts';
import { useItemComes } from '../hooks/use-item-comes.ts';
import { useFerretList } from '../hooks/use-with-ferret.ts';
import { useAgendaLinks } from '../lib/agenda-links.ts';
import { chatSubject } from '../lib/chat-subject.ts';
import { closedItems } from '../lib/closed-items.ts';
import { ferretOrder } from '../lib/ferret-order.ts';
import { openedByItself } from '../lib/first-item.ts';
import { useAgendaOverlay } from '../lib/use-agenda-overlay.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { ferretQuery } from '../lib/ask-find.ts';
import { chatLineMode } from '../lib/chat-line-mode.ts';
import { chipCount, needsBadge, spokenPart } from '../lib/chip-count.ts';
import { boardOf } from '../lib/ask-answer.ts';
import { groupAsks } from '../lib/group-asks.ts';
import { waitingItems } from '../lib/plain-answers.ts';
import { composerQuoteTarget, daemonFerretScope, useDeviceBusy, useHarnessPromptCards } from '../shell.ts';

/** A place this chat's foot keeps (`data-dock-place`), if it has it; found again whenever the foot changes. */
function useDockPlace(anchor: RefObject<HTMLElement | null>, name: 'agenda' | 'chat-answers'): HTMLElement | null {
  const [place, setPlace] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const scope = anchor.current?.closest('.fy-chat-input') ?? null;
    if (scope === null) {
      setPlace(null);
      return undefined;
    }
    // An opened item's own box (`[data-ask-reply]`) shows the row too, but the number is not drawn there: it would be a second way to the same place.
    const find = (): void => {
      const found = scope.querySelector<HTMLElement>(`[data-dock-place="${name}"]`);
      setPlace(found !== null && found.closest('[data-ask-reply]') === null ? found : null);
    };
    find();
    const watch = new MutationObserver(find);
    watch.observe(scope, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [anchor, name]);
  return place;
}

function AgendaLine({
  runtime,
  ferret,
  inItem,
  itemAtBox,
}: {
  readonly runtime: AgendaRuntime;
  readonly ferret: string;
  readonly inItem: boolean;
  readonly itemAtBox: ItemAtBox | undefined;
}) {
  const daemon = runtime.connection.daemonId;
  const { open: openAgenda } = useAgendaOverlay();
  const [open, setOpen] = useState(false);
  const sheet = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const place = useDockPlace(anchor, 'agenda');
  const answersPlace = useDockPlace(anchor, 'chat-answers');
  /** The item whose answers stand over the message box now. */
  const [standing, setStanding] = useState<AskRow['id'] | undefined>(undefined);
  const close = useCallback(() => setOpen(false), []);
  const { list } = useAskList(runtime, ferretQuery(ferret), { names: false });
  // The harness's own card for a ferret's wait on a permission prompt or a dialog, while it is shown in this chat, says what the
  // number would, so it does not count that wait a second time; the Inbox and the Agenda tab keep it. A card that is not
  // shown (its plugin off or blocked, the prompt unreadable) leaves the wait counted: the number is then the owner's only notice.
  const cards = useHarnessPromptCards(ferret);
  const mine = useFerretList(runtime, ferret, list, open);
  const rows = mine.filter(
    row => !harnessCardShowsAsk({ kind: row.harnessPromptKind, id: row.harnessPromptId }, cards),
  );
  const groups = groupAsks(rows);
  // Whatever the ferret's mode: one open item is a number (the item stays until it is answered).
  const drawn = !list.held && groups.length > 0 && place !== null;
  // Tells the app shell whether this chat HAS the place for the number, so its side toggle counts the asks only when it has none. It is
  // the place that is said, not whether a number is drawn in it: a wait whose own card stands in this chat (a permission prompt) leaves no
  // number, and the toggle must not then count it either, since the card shows it. Said once the list was read; before that the shell takes
  // it as drawn, so no count flashes.
  const read = list.next !== undefined;
  const hasPlace = place !== null;
  useEffect(() => {
    if (!read) return undefined;
    chatLineMode.report(daemon, ferret, hasPlace);
    return () => chatLineMode.forget(daemon, ferret);
  }, [daemon, ferret, read, hasPlace]);
  // The number went (the last item is done): its list goes with it, and does not spring open when another item comes.
  useEffect(() => {
    if (!drawn) setOpen(false);
  }, [drawn]);
  // THE FERRET'S PAGE OPENS ITS FIRST ITEM (`hooks/use-first-item.ts`): once per opening, while something needs the person, from the machine's own list
  // and over an address that names nothing else; never inside an item's own box. `list.next` is set once the list was read.
  const links = useAgendaLinks();
  const busy = useDeviceBusy();
  const settled = list.next !== undefined && !list.held && !list.failed;
  const cut = typeof list.next === 'string';
  const bare = (): boolean =>
    window.location.pathname === links.chat(daemon, ferret) &&
    window.location.search === '' &&
    window.location.hash === '';
  const about = useSyncExternalStore(chatSubject.subscribe, chatSubject.now, chatSubject.now);
  const subject = !inItem && about?.daemon === daemon && about.ferret === ferret ? about.row : undefined;
  // Left for another page: what he writes here later is about nothing any more. An item or the Inbox over this chat is no leaving.
  useEffect(
    () => () => {
      const { pathname } = window.location;
      const mine = chatSubject.now();
      if (!inItem && mine?.daemon === daemon && mine.ferret === ferret && pathname !== links.chat(daemon, ferret))
        if (!pathname.includes('/agenda')) chatSubject.drop();
    },
    [daemon, ferret, inItem, links],
  );
  const openItem = (row: AskRow, board = boardOf(row)): void => {
    chatSubject.drop();
    // From here on it is one he saw open, however soon he closes it.
    closedItems.note(daemon, row, undefined);
    openAgenda({ daemon, ferret: board, ask: row.id, alone: true });
  };
  useFirstItem({
    ferret: `${daemon}/${ferret}`,
    settled,
    item: ferretOrder(
      groups.find(group => group.id === 'needs-you')?.rows ?? [],
      runtime.answers.outbox.refusals().filter(each => each.daemonId === daemon),
    ).find(row => !closedItems.stands(daemon, row)),
    bare,
    busy,
    // The address is still the ferret's page, an item of it, or the item this page opened (which may stand under another board's name).
    stillHere: () =>
      window.location.pathname === links.chat(daemon, ferret) ||
      window.location.pathname.includes(`/agenda/${encodeURIComponent(ferret)}/`) ||
      window.location.pathname.split('/').some(openedByItself),
    off: inItem,
    open: openItem,
  });
  // One that does not need him any more (answered, put off) is a new one when it does again.
  const resting = settled
    ? rows
        .filter(row => row.waiting !== 'owner' || row.reply !== undefined)
        .map(row => row.id)
        .join(' ')
    : '';
  useEffect(() => {
    for (const id of resting.split(' ')) closedItems.forget(daemon, id);
  }, [daemon, resting]);
  // AND THE ONE THAT COMES WHILE THE PERSON SITS HERE (`hooks/use-item-comes.ts`): once, and only when nobody types, reads above or has something open.
  useItemComes({
    needs: settled ? (groups.find(group => group.id === 'needs-you')?.rows ?? []) : undefined,
    cutAt: cut ? list.rows.reduce((newest, row) => (row.at > newest ? row.at : newest), '') : undefined,
    isBack: row => runtime.answers.wasUndone(daemon, row.id) || runtime.answers.refusalOf(daemon, row.id) !== undefined,
    bare,
    busy,
    box: () => {
      const box = composerQuoteTarget(daemonFerretScope({ daemonId: daemon }, ferret));
      return {
        place: anchor.current?.closest('.fy-chat-input') ?? null,
        holds: (box?.draft() ?? '').trim() !== '' || box?.holdsMore?.() === true,
      };
    },
    off: inItem,
    open: openItem,
  });
  const count = chipCount(groups, cut);
  const lead = count.shown[0];
  // The big number: only what needs the owner (one source, the "Needs you" group); nothing waits, no badge.
  const badge = needsBadge(groups, cut);
  // ONE press, not three (lizzette, 2026-12-26: "5.0 comes to 2 presses tonight"): when EXACTLY ONE item of this ferret needs the owner and nothing else
  // stands in the list (the list is not cut short, no new answer waits to be read, nothing rests), a list of one row is needless: the press opens THAT
  // item at once, over the chat like a press on its row. Two or more, a cut list or a new answer: the list, as before.
  const only =
    !cut && groups.length === 1 && groups[0]?.id === 'needs-you' && groups[0].rows.length === 1
      ? groups[0].rows[0]
      : undefined;
  const answers = count.parts.find(part => part.id === 'answers');
  // ONE gentle movement when the number of items that need the owner (or whose answer is new) GROWS: only a rise from a number already KNOWN
  // here (a list read and empty is 0, so the first item that arrives calls; a chat opened with 3 moves nothing, a reload, a reconnect or another
  // chat starts from nothing), never a fall. The movement is taken away when it ends (and at the latest after a second, with reduced motion
  // it never plays), so the button that comes back (an item opened and closed) does not play it again without a new item.
  const waiting = groups
    .filter(group => group.id === 'needs-you' || group.id === 'answers')
    .reduce((sum, group) => sum + group.rows.length, 0);
  const knownWaiting = read && !list.held && place !== null ? waiting : null;
  const lastWaiting = useRef<number | null>(null);
  const risen = useRef(0);
  const [moving, setMoving] = useState<'a' | 'b' | null>(null);
  useEffect(() => {
    const before = lastWaiting.current;
    lastWaiting.current = knownWaiting;
    if (before !== null && knownWaiting !== null && knownWaiting > before) {
      risen.current += 1;
      setMoving(risen.current % 2 === 1 ? 'a' : 'b');
    }
  }, [knownWaiting]);
  useEffect(() => {
    if (moving === null) return undefined;
    const done = setTimeout(() => setMoving(null), 1000);
    return () => clearTimeout(done);
  }, [moving]);
  useEffect(() => {
    if (!drawn) setMoving(null);
  }, [drawn]);
  return (
    <>
      <span aria-hidden="true" data-dock-anchor="" hidden ref={anchor} />
      {drawn && open ? (
        <AgendaDrawer
          count={count}
          groups={groups}
          id={sheet}
          onAll={
            cut
              ? () => {
                  close();
                  openAgenda({ daemon });
                }
              : undefined
          }
          onClose={close}
          onOpen={(row, board) => {
            // The list closes behind the item: Back from it is the chat, and no list stands open under it.
            close();
            openItem(row, board);
          }}
          runtime={runtime}
        />
      ) : null}
      {answersPlace === null
        ? null
        : createPortal(
            <>
              <AnsweredInChat ferret={ferret} onBack={({ ask }) => openAgenda({ daemon, ferret, ask, alone: true })} />
              <FerretEnd
                ferret={ferret}
                list={list}
                onList={drawn ? () => setOpen(true) : undefined}
                onOpen={openItem}
                runtime={runtime}
                standing={standing}
              />
              {subject === undefined ? null : (
                <ChatSubject
                  ferret={ferret}
                  itemAtBox={itemAtBox}
                  key={subject.id}
                  onOpen={openItem}
                  row={subject}
                  runtime={runtime}
                />
              )}
              {/* One item at the box at a time: the one he took with him. */}
              {subject !== undefined ? null : (
                <ChatAnswers
                  ferret={ferret}
                  itemAtBox={itemAtBox}
                  onOpen={openItem}
                  // Every row counts here, also one whose own card stands in this chat: two waits never show the answers of one.
                  // A list this device only held, or one cut short, does not know that it is the only one.
                  alone={read && !list.held && !cut && waitingItems(list.rows).length === 1}
                  onStand={setStanding}
                  rows={waitingItems(list.rows)}
                  runtime={runtime}
                />
              )}
            </>,
            answersPlace,
          )}
      {drawn && lead !== undefined
        ? createPortal(
            <button
              aria-controls={only === undefined && open ? sheet : undefined}
              aria-expanded={only === undefined ? open : undefined}
              aria-haspopup={only === undefined ? 'dialog' : undefined}
              // Whole: with what rests, which the number does not draw; the one that opens an item says so.
              aria-label={`Agenda, ${count.parts.map(part => spokenPart(part, part.id)).join(', ')}${only === undefined ? '' : ', open it'}`}
              className="fy-agenda-number"
              data-agenda-line=""
              // Two names for one movement, so a second rise replays it without drawing the button again (which would take its focus).
              data-grew={moving ?? undefined}
              onAnimationEnd={() => setMoving(null)}
              data-tone={count.tone}
              onClick={event => {
                // Safari does not focus a pressed button; the list gives the focus back to whatever had it.
                event.currentTarget.focus();
                if (only !== undefined) {
                  close();
                  openItem(only);
                  return;
                }
                setOpen(!open);
              }}
              type="button"
            >
              <Inbox aria-hidden="true" className="fy-agenda-number__icon" size={16} />
              {badge === undefined ? (
                // What is with the ferret is no number: the way to its list stays, and the spoken name says it.
                lead.id === 'waiting' ? null : (
                  <span className="fy-agenda-number__n">{lead.number}</span>
                )
              ) : (
                <span aria-hidden="true" className="fy-agenda-number__badge" data-agenda-badge="">
                  {badge}
                </span>
              )}
              {answers !== undefined && answers.id !== lead.id ? (
                <span aria-hidden="true" className="fy-agenda-number__dot" data-new-answer="" />
              ) : null}
            </button>,
            place,
          )
        : null}
    </>
  );
}

export function createAgendaLinePanel(runtime: AgendaRuntime) {
  return function AgendaLinePanel(props: PanelProps) {
    const { subject } = props;
    if (subject === undefined || subject === '') return null;
    // The panel is also drawn in an item's own box (with the item): nothing opens by itself there.
    const { item, itemAtBox } = props as { readonly item?: string; readonly itemAtBox?: ItemAtBox };
    const inItem = item !== undefined;
    // A list left open belongs to that ferret: another chat starts closed.
    return <AgendaLine inItem={inItem} itemAtBox={itemAtBox} key={subject} ferret={subject} runtime={runtime} />;
  };
}
