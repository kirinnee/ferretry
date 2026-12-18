/**
 * THE REQUESTS MODAL: when the app opens (or a Request is raised while it is open), the cards waiting on THIS machine
 * show as a modal, one at a time, lowest rank first (a code) and the newest first. The shell mounts it once per paired
 * machine at the frame root (`shell.background`, so it is there on every page, phone included), and it draws nothing
 * while no card is waiting. Asks owns it; a plugin gives it cards through the shell's request seam
 * (`useRegisterRequestKind`), and each card draws itself. Vault's code card is the first kind.
 *
 * - ONE MODAL AT A TIME, APP-WIDE. Every open dialog makes the rest of the page inert, so two machines' dialogs open
 *   together would lock each other out. A host with a card waits for its seat (`modalSeat`) and draws when it holds it;
 *   it keeps reading in the meantime. The Dialog stays MOUNTED while it waits and after it closes (`open` goes false
 *   rather than the host returning nothing), so the focus goes back to where it was and never to the page body.
 * - THE LIST is every registered kind's own, read on mount, whenever a kind says it changed, and every few seconds
 *   while a card is on screen (the daemon re-observes a card's target on its own; Send comes back by itself). Each kind's
 *   result is shown and kept ON ITS OWN: a kind that is slow shows nothing of its own yet and holds nobody else back, and
 *   a kind that cannot be read right now keeps showing what it last listed.
 * - A TAP names a card: `?ask=A3` on a notification's routed address opens exactly that card (`notificationOpened`),
 *   and so does the shell's `openRequest` (any plugin's app half may call it); an app opened COLD by the tap has the
 *   address instead, and the first host to mount reads it from there. The tap stays PENDING until a kind lists the card, or
 *   until every registered kind has listed and none had it, or a short deadline (`TAP_WAIT`) passes: a kind that registers
 *   late (Vault, a moment after Asks) is waited for, and nothing else is shown in the meantime.
 * - A STALE CARD (older than the kind says) is observed by its kind the moment it opens, and then read again.
 * - A LOCKED MACHINE says so on the card and points at the Unlock on that machine's page: its reads wait for the
 *   unlock, and a card that quietly never refreshes is a failure nobody sees.
 * - NOTHING SECRET is read or kept here: a card is facts and a drawing, and the value is typed into the card's own form,
 *   which sends it and forgets it. While the modal is open `<html data-fy-input-modal="open">` says so.
 *
 * The one Dialog call is below; the full-screen variant is a one-line change there.
 */
import {
  type BackgroundViewProps,
  type RequestCard,
  type RequestKind,
  useLockedDaemons,
  useRequestKinds,
} from '@ferretry/app';
import { Dialog } from '@ferretry/app/ui';
import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { chooseCard, isStale, orderCards, TAP_WAIT } from './requests-model.ts';
import { holdModalSignal, modalSeat, takeColdAsk, tappedAsks } from './requests-seat.ts';

const POLL_MS = 3_000;

export function RequestsHost({ daemon }: BackgroundViewProps) {
  const kinds = useRequestKinds(daemon);
  const [cards, setCards] = useState<readonly RequestCard[]>([]);
  const [currentKey, setCurrentKey] = useState<string | undefined>();
  // The card that has settled (sent, refused, cancelled), by ITS key: a late answer of a card the owner has already left
  // must never settle the one now on screen.
  const [settledKey, setSettledKey] = useState<string | undefined>();
  // A tapped ask no read has confirmed yet: a locked machine never answers, and the owner is told why.
  const [tappedWait, setTappedWait] = useState(false);
  const locked = useLockedDaemons().includes(daemon);
  // What the choosing reads between renders. The card on screen is kept as last read: once it is sent the daemon stops
  // listing it, and the card must still say what happened rather than vanish.
  const live = useRef({
    cards: [] as readonly RequestCard[],
    currentKey: undefined as string | undefined,
    settledKey: undefined as string | undefined,
    dismissed: new Set<string>(),
    pinnedAsk: undefined as string | undefined,
    kept: undefined as RequestCard | undefined,
    // Per kind (by the kind itself): the last list it gave, and which read of it is the newest.
    byKind: new Map<RequestKind, readonly RequestCard[]>(),
    reads: new Map<RequestKind, number>(),
    kinds: [] as readonly RequestKind[],
    // The kinds that have listed since the tap.
    reported: new Set<RequestKind>(),
    alive: true,
  });

  const reselect = useCallback((list: readonly RequestCard[], read = true): void => {
    const now = live.current;
    // A tap is honoured once: by the card it named, or by reads that find this machine has no such card (every registered
    // kind has listed since the tap and none had it); until then it is held, and no other card is chosen.
    if (read && now.pinnedAsk !== undefined) {
      const found = orderCards(list).some(card => card.ask === now.pinnedAsk);
      const asked = now.kinds.length > 0 && now.kinds.every(kind => now.reported.has(kind));
      if (found || asked) {
        // A card that was found is chosen below by this very tap; one that was not lets the queue order take over.
        if (!found) now.pinnedAsk = undefined;
        setTappedWait(false);
      }
    }
    const pinned = now.pinnedAsk;
    const key = chooseCard({
      cards: list,
      currentKey: now.currentKey,
      settled: now.settledKey !== undefined && now.settledKey === now.currentKey,
      dismissed: now.dismissed,
      pinnedAsk: pinned,
    });
    if (read && pinned !== undefined && list.some(card => card.key === key && card.ask === pinned))
      now.pinnedAsk = undefined;
    if (key !== now.currentKey) {
      now.currentKey = key;
      setCurrentKey(key);
    }
  }, []);

  /** What every registered kind last listed, kind by kind: a kind no longer registered is left out. */
  const publish = useCallback((): void => {
    const now = live.current;
    const open = now.kinds.flatMap(kind => now.byKind.get(kind) ?? []);
    now.cards = open;
    setCards(open);
    reselect(open);
  }, [reselect]);

  const relist = useCallback(async (): Promise<void> => {
    const now = live.current;
    now.kinds = kinds;
    // Each kind is read and shown on its own. A kind that cannot be read right now keeps what it last listed, and one that
    // never answers holds nobody else back.
    await Promise.all(
      kinds.map(async kind => {
        const read = (now.reads.get(kind) ?? 0) + 1;
        now.reads.set(kind, read);
        let list: readonly RequestCard[] | undefined;
        try {
          list = await kind.list();
        } catch {
          list = undefined;
        }
        // An older read of this kind that finished late must not undo a newer one.
        if (!now.alive || now.reads.get(kind) !== read) return;
        if (list !== undefined) {
          now.byKind.set(kind, list);
          now.reported.add(kind);
        }
        publish();
      }),
    );
  }, [kinds, publish]);

  const openAsk = useCallback(
    (ask: string): void => {
      live.current.pinnedAsk = ask;
      live.current.reported = new Set();
      setTappedWait(true);
      // The card may already be in hand: show it now; the read below confirms (or finds the machine has no such card).
      reselect(live.current.cards, false);
      void relist();
    },
    [reselect, relist],
  );

  useEffect(() => {
    const now = live.current;
    now.alive = true;
    void relist();
    const cancels = kinds.map(kind => kind.subscribe?.(() => void relist()));
    const tapped = tappedAsks.take(daemon) ?? takeColdAsk(daemon);
    if (tapped !== undefined) openAsk(tapped);
    const unsubscribe = tappedAsks.subscribe(who => {
      if (who !== daemon) return;
      const ask = tappedAsks.take(daemon);
      if (ask !== undefined) openAsk(ask);
    });
    return () => {
      now.alive = false;
      for (const cancel of cancels) cancel?.();
      unsubscribe();
    };
  }, [kinds, daemon, relist, openAsk]);

  // A tap is waited for a short while, and then given up (the queue order takes over). A locked machine's reads wait for the
  // unlock, so its notice stays until the owner says "Not now".
  useEffect(() => {
    if (!tappedWait || locked) return;
    const timer = setTimeout(() => {
      const now = live.current;
      if (now.pinnedAsk === undefined) return;
      now.pinnedAsk = undefined;
      setTappedWait(false);
      reselect(now.cards, false);
    }, TAP_WAIT.ms);
    return () => clearTimeout(timer);
  }, [tappedWait, locked, reselect]);

  const card =
    cards.find(each => each.key === currentKey) ??
    (currentKey !== undefined && settledKey === currentKey ? live.current.kept : undefined);
  if (card !== undefined && card.key === currentKey) live.current.kept = card;
  const settled = card !== undefined && settledKey === card.key;
  // A tap on a locked machine has no card to show yet: the notice alone is drawn, so the tap is never met by nothing.
  const noticeOnly = card === undefined && locked && tappedWait;
  const wants = card !== undefined || noticeOnly;

  // Join the queue while there is something to show; leave when there is not (a passive effect, so a closing card has
  // put the focus back before the next machine's modal opens).
  useEffect(() => (wants ? modalSeat.join(daemon) : undefined), [wants, daemon]);
  const seated = useSyncExternalStore(modalSeat.subscribe, () => modalSeat.holds(daemon));
  const open = wants && seated;

  // The one plain signal that a modal is up (read by the parts of the app that must not move the screen under it).
  useEffect(() => (open ? holdModalSignal() : undefined), [open]);

  // While a card is on screen: read again every few seconds.
  useEffect(() => {
    if (!open || currentKey === undefined || settled) return;
    const timer = setInterval(() => void relist(), POLL_MS);
    return () => clearInterval(timer);
  }, [open, currentKey, settled, relist]);

  // A stale card was last observed a while ago: its kind looks at the target again the moment it opens, and the cards
  // are read again for what it saw.
  const shownKey = open ? currentKey : undefined;
  useEffect(() => {
    const opened = live.current.cards.find(each => each.key === shownKey);
    if (opened?.observe === undefined || live.current.settledKey === opened.key || !isStale(opened, Date.now())) return;
    void opened
      .observe()
      .catch(() => undefined)
      .then(() => relist());
  }, [shownKey, relist]);

  const waiting =
    card === undefined
      ? []
      : orderCards(cards).filter(each => each.key !== card.key && !live.current.dismissed.has(each.key));
  const next = (): void => {
    const now = live.current;
    if (card !== undefined) now.dismissed.add(card.key);
    now.currentKey = undefined;
    now.kept = undefined;
    setCurrentKey(undefined);
    reselect(now.cards);
  };
  const later = (): void => {
    const now = live.current;
    for (const each of now.cards) now.dismissed.add(each.key);
    // A tap that was waiting on a locked machine is put off with the rest.
    now.pinnedAsk = undefined;
    setTappedWait(false);
    next();
  };
  const settle = (key: string): void => {
    live.current.settledKey = key;
    setSettledKey(key);
    void relist();
  };

  return (
    <Dialog
      ariaLabel="A ferret needs you"
      closeLabel="Not now"
      footer={
        card === undefined || (waiting.length === 0 && !settled) ? undefined : (
          <div className="flex w-full items-center justify-between gap-3">
            <p className="m-0 text-meta text-muted" data-requests-more="">
              {waiting.length === 0 ? '' : `${waiting.length} more waiting`}
            </p>
            {settled ? (
              <button className="kt-btn" data-requests-next="" data-variant="primary" onClick={next} type="button">
                {waiting.length === 0 ? 'Close' : 'Next'}
              </button>
            ) : null}
          </div>
        )
      }
      onClose={later}
      open={open}
      title={card === undefined ? 'This machine is locked' : card.title}
      width="34rem"
    >
      <div data-requests-modal="" data-requests-modal-card={card?.key}>
        {locked ? (
          <p className="m-0 mb-3 text-ui leading-base text-warn" data-requests-locked="" role="status">
            This machine is locked, so what you see here may be out of date
            {card === undefined ? ' and cannot be read yet' : ''}. Choose “Not now”, then press Unlock at the top of
            this machine’s page.
          </p>
        ) : null}
        {card === undefined ? null : (
          <Fragment key={card.key}>
            {card.render({ onDone: () => settle(card.key), onRefresh: () => void relist() })}
          </Fragment>
        )}
      </div>
    </Dialog>
  );
}
