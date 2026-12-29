/**
 * (The file is named `screen.tsx` so the package's knip entry pattern for lazily loaded views covers it.)
 * ONE MERGE CARD, LIVE: `%merge:octo/demo#7` alone in a paragraph of a ferret's own words (which texts and which paragraphs is the reader's to
 * say: Conversation's `with-merge-cards.ts`), and the question a ferret's `gh pr merge` asks (the agenda mounts the same card). It is read when it comes near the screen, again when the daemon says the project's pull requests
 * changed, and on a slow beat while it is open and in sight.
 *
 *  - WHAT IS PRESSED IS WHAT WAS SEEN. A new head, another branch, another way of merging or another number of failed checks under a button that
 *    could be pressed takes the button away until "Show the new version"; the daemon compares all of it once more at the press.
 *  - NO PRESS BY CHANCE. The button does nothing for half a second after the card came, became ready or moved on the screen (a chat grows while
 *    it is read), and a press on one card stops them all for that long: two cards under one finger are one merge at most.
 *  - ONLY THE PROJECT THE TEXT STANDS IN, read and merged as that project's account; any other repository is one sentence.
 */
import { type LinkPlace, useLinkPlace, useRead, useViewPlace, whileVisible } from '@ferretry/app';
import { useNear } from '@ferretry/app/ui';
import type { AppComponent, RendererProps } from '@ferretry/kernel/manifest';
import { type MouseEvent, type RefObject, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { type CardStand, type MergeCard, PullsChanged } from '../../../contract/index.ts';
import { type PullAddress, type PullsClient, pullParams, pullsApi, reasonOf } from '../../lib/client.ts';
import { pageOfThing } from '../../lib/open-thing.ts';
import { projectReposOf, repoKey } from '../../lib/project-repos.ts';
import { actOf, type CardPress, MergeCardView, TOO_SOON_WORDS } from './merge-card-view.tsx';
import { type MergePhase, useMerge } from './use-merge.ts';

/** How long the button does nothing after the card came, became ready or moved, and after any press on a card. */
export const SETTLE_MS = 500;
/** How often a card that can be pressed looks whether it has moved. */
const LOOK_MS = 100;
/** A card that is open and in sight is read again this often; the daemon's own word comes first. */
const BEAT_MS = 45_000;
/**
 * Up to this is no move: a font arriving, or the look's own play with a button, which goes from two pixels up under a mouse to three down when it is
 * held. A button is far higher than this, so hardly anything else can have come under the finger.
 */
const MOVED_PX = 8;

export const NOT_THIS_PROJECT = 'It is not a pull request of this project, so it cannot be merged from here.';
const NO_PROJECT = 'Ferretry could not read which project this is, so it cannot be merged from here.';
const NOT_READ_NOW = 'Ferretry could not read it again just now.';

const Named = z.object({ repo: z.string(), number: z.number().int().positive() });

/**
 * `stands`: the box offers the merge, or says it is done; `false` whenever it does not, for whatever reason, so another way must stand.
 * `tells`: it shows the pull request, read from GitHub, so nobody has to say it again.
 * `stand`: what it says of the merge, so words beside it can say what another way of saying yes does then.
 */
type OnStands = (stands: boolean, tells: boolean, stand: CardStand | undefined) => void;
/** The box's one act, for a page that draws the button itself. A press while it is held does nothing. */
interface GivenAct {
  readonly label: string;
  readonly held: boolean;
  /** To stand beside the button for a moment: why the last press did not count. */
  readonly note?: string;
  readonly press: () => void;
}
/** `undefined` while the box offers nothing. */
type OnAct = (act: GivenAct | undefined) => void;
const onActOf = (value: unknown): OnAct | undefined => {
  const given = (value as { readonly onAct?: unknown } | null)?.onAct;
  return typeof given === 'function' ? (given as OnAct) : undefined;
};
const standsOf = (value: unknown): OnStands | undefined => {
  const given = (value as { readonly onStands?: unknown } | null)?.onStands;
  return typeof given === 'function' ? (given as OnStands) : undefined;
};
function useSaidStands(
  onStands: OnStands | undefined,
  stands: boolean | undefined,
  tells = false,
  stand?: CardStand | undefined,
): void {
  useEffect(() => {
    if (stands !== undefined) onStands?.(stands, tells, stand);
  }, [onStands, stands, tells, stand]);
}

/** How long the line about a press that did not count stands. */
const TOO_SOON_MS = 4_000;

/** When any card was last pressed: one finger, one merge. */
let lastPress = Number.NEGATIVE_INFINITY;

/** What a press would merge: another one of these is another merge. */
const whatOf = (card: MergeCard): string =>
  JSON.stringify([card.headSha, card.baseRef, card.method, card.account.id, card.checks?.failed ?? 0]);

/**
 * Whether a press may count now: the button has stood still, as it is and with nothing over it, for {@link SETTLE_MS}. A window that closes on the
 * first tap of two leaves the second to what lay under it, and that is no yes. Where the page draws the button (`placed`) only what
 * it would merge counts, for the button is not in the box.
 */
function useStoodStill(
  box: RefObject<HTMLElement | null>,
  ready: boolean,
  what: string | undefined,
  placed: boolean,
): () => boolean {
  const since = useRef(Number.POSITIVE_INFINITY);
  const at = useRef<{ readonly x: number; readonly y: number } | undefined>(undefined);
  const look = useCallback((): void => {
    const shown = box.current;
    if (shown === null) return;
    // The button itself: a line that comes inside the box moves it, and the box stays where it is.
    const button = shown.querySelector('[data-merge-card-button]') ?? shown;
    const { left, top, width, height } = button.getBoundingClientRect();
    // Its middle: a look may draw a held button a little smaller, and only its edges move then.
    const [x, y] = [left + width / 2, top + height / 2];
    if (!placed && !button.contains(document.elementFromPoint(x, y))) {
      // Covered or out of sight: its time starts anew when it is on top again.
      at.current = undefined;
      since.current = Number.POSITIVE_INFINITY;
      return;
    }
    const was = at.current;
    if (was !== undefined && (placed || (Math.abs(y - was.y) <= MOVED_PX && Math.abs(x - was.x) <= MOVED_PX))) return;
    // Kept from here on, so many small moves are one move.
    since.current = performance.now();
    at.current = { x, y };
  }, [box, placed]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another thing to merge under the same button starts the time anew, though it is read nowhere inside.
  useEffect(() => {
    if (!ready) return undefined;
    at.current = undefined;
    look();
    const every = setInterval(look, LOOK_MS);
    return () => clearInterval(every);
  }, [ready, what, look]);
  return useCallback(() => {
    look();
    const now = performance.now();
    return now - since.current >= SETTLE_MS && now - lastPress >= SETTLE_MS;
  }, [look]);
}

const pressOf = (phase: MergePhase): CardPress =>
  phase.status === 'sending' || phase.status === 'unknown'
    ? { status: phase.status }
    : phase.status === 'failed'
      ? phase
      : { status: 'idle' };

function OpenCard({
  client,
  address,
  daemon,
  ferret,
  onStands,
  onAct,
  refused,
}: {
  readonly refused: boolean;
  readonly onAct: OnAct | undefined;
  readonly client: PullsClient;
  readonly address: PullAddress;
  readonly daemon: string | undefined;
  readonly ferret: string | undefined;
  readonly onStands: OnStands | undefined;
}) {
  const api = pullsApi(client);
  const { project, owner, name, number } = address;
  const { value, error, refresh } = useRead(
    call => api.card({ params: pullParams({ project, owner, name, number }), quiet: true, ...call }),
    [api, project, owner, name, number],
    { every: card => (card === undefined || card.state === 'open' ? BEAT_MS : undefined), onReturn: true },
  );
  useEffect(() => {
    const changed = whileVisible(() => void refresh());
    return client.subscribe?.(PullsChanged, change => {
      if (change.project === project && (change.numbers === undefined || change.numbers.includes(number))) changed();
    });
  }, [client, refresh, project, number]);

  useSaidStands(
    onStands,
    value === undefined && error === undefined
      ? undefined
      : value?.stand === 'merged' || (value?.stand === 'ready' && error === undefined && !refused),
    value !== undefined && error === undefined,
    error === undefined ? value?.stand : undefined,
  );

  const box = useRef<HTMLDivElement | null>(null);
  const [tooSoon, setTooSoon] = useState<number>();
  useEffect(() => {
    if (tooSoon === undefined) return undefined;
    const over = setTimeout(() => setTooSoon(undefined), TOO_SOON_MS);
    return () => clearTimeout(over);
  }, [tooSoon]);
  // After a press the card is read anew first: "Try again" is offered on what stands now, never on what was refused.
  const [rereading, setRereading] = useState(false);
  const readAnew = (): void => {
    setRereading(true);
    void refresh().finally(() => setRereading(false));
  };
  const { phase, mergeCard, clear } = useMerge(client, address, value?.account, {
    onChanged: readAnew,
    onAccountChanged: readAnew,
  });
  // What stood under the button when it could last be pressed; it stays until the reader looks again.
  const [seen, setSeen] = useState<string | undefined>(undefined);
  const what = value === undefined ? undefined : whatOf(value);
  const ready = value?.stand === 'ready';
  useEffect(() => {
    if (ready) setSeen(current => current ?? what);
  }, [ready, what]);
  const moved = seen !== undefined && what !== undefined && seen !== what && value?.state === 'open';
  const still = useStoodStill(box, ready && !moved, what, onAct !== undefined);
  const merged = phase.status === 'merged' && value?.state === 'open';
  const card: MergeCard | undefined =
    value === undefined
      ? undefined
      : merged
        ? { ...value, state: 'merged', stand: 'merged' }
        : error !== undefined && value.state === 'open'
          ? { ...value, stand: 'not-known-yet', words: NOT_READ_NOW }
          : value;
  const press: CardPress = moved && phase.status !== 'sending' ? { status: 'moved' } : pressOf(phase);
  const lookAgain = (): void => {
    clear();
    // Looked at from now on: what comes after this is another change.
    setSeen(ready ? what : undefined);
    void refresh();
  };
  const merge = (): void => {
    if (value === undefined) return;
    // Never kept, never repeated: it says so, and the next press is the person's own.
    const counts = still();
    setTooSoon(counts ? undefined : performance.now());
    if (!counts) return;
    lastPress = performance.now();
    void mergeCard(value.method, value.headSha, {
      baseRef: value.baseRef,
      failedChecks: value.checks?.failed ?? 0,
      ...(ferret === undefined ? {} : { ferret }),
    });
  };
  const act = card === undefined ? undefined : actOf({ card, press, refused, rereading });
  // The press of what is drawn NOW, whenever the page's button is pressed.
  const doAct = useRef<() => void>(() => undefined);
  useEffect(() => {
    doAct.current = act === undefined || act.held ? () => undefined : act.does === 'look' ? lookAgain : merge;
  });
  const label = act?.label;
  const held = act?.held === true;
  const quick = tooSoon !== undefined;
  useEffect(() => {
    onAct?.(
      label === undefined
        ? undefined
        : { label, held, ...(quick ? { note: TOO_SOON_WORDS } : {}), press: () => doAct.current() },
    );
  }, [onAct, label, held, quick]);
  useEffect(() => () => onAct?.(undefined), [onAct]);

  if (card === undefined)
    return (
      <p className="m-0 text-meta text-muted" ref={box} role="status">
        {owner}/{name} #{number}
        {error === undefined ? '' : `: ${reasonOf(error)}`}
      </p>
    );
  const page =
    daemon === undefined
      ? undefined
      : pageOfThing(daemon, { kind: 'pull', project, owner, name, number, tab: 'files' });
  return (
    <div ref={box}>
      <MergeCardView
        card={card}
        onLookAgain={lookAgain}
        onMerge={merge}
        actElsewhere={onAct !== undefined}
        onOpen={(event: MouseEvent<HTMLAnchorElement>) => {
          if (page?.here() === true) event.preventDefault();
        }}
        refused={refused}
        rereading={rereading}
        tooSoon={tooSoon !== undefined}
        press={press}
        to={page?.to}
      />
    </div>
  );
}

function PlacedCard({
  client,
  place,
  repo,
  number,
  onStands,
  onAct,
}: {
  readonly onAct: OnAct | undefined;
  readonly client: PullsClient;
  readonly place: LinkPlace;
  readonly repo: string;
  readonly number: number;
  readonly onStands: OnStands | undefined;
}) {
  const view = useViewPlace();
  const daemon = view?.daemon;
  // Only what the daemon has refused this device hides the button; the route decides again at the press.
  const refused = view?.authority('secrets', 'configure').kind === 'refused';
  const places = projectReposOf(client);
  const placeId = JSON.stringify(place);
  const subscribe = useCallback(
    (listener: () => void) => places.watch(JSON.parse(placeId) as LinkPlace, listener),
    [places, placeId],
  );
  const version = useSyncExternalStore(subscribe, () => places.known(place).version);
  const { answer } = places.known(place);
  const [owner = '', name = ''] = repo.split('/');
  const held = answer?.repos.get(repoKey({ owner, name }));
  const none = answer === undefined || held === undefined;
  useSaidStands(onStands, none && version > 0 ? false : undefined);
  if (none)
    return (
      <p className="m-0 text-meta text-muted" data-merge-card-none="" role="status">
        {repo} #{number}
        {version === 0 ? '' : `: ${answer === undefined ? NO_PROJECT : NOT_THIS_PROJECT}`}
      </p>
    );
  return (
    <OpenCard
      address={{ project: answer.project, owner: held.owner, name: held.name, number }}
      client={client}
      daemon={daemon}
      ferret={'ferret' in place ? place.ferret : undefined}
      onStands={onStands}
      onAct={onAct}
      refused={refused}
    />
  );
}

/** `reference:%merge`: what Conversation mounts for the token. The value is the repository and the number, and nothing a ferret worded. */
export const createMergeCard = (client: PullsClient): AppComponent<RendererProps> =>
  function MergeCardRenderer({ value }: RendererProps) {
    const place = useLinkPlace();
    const box = useRef<HTMLDivElement | null>(null);
    const near = useNear(box);
    const named = Named.safeParse(value);
    useSaidStands(standsOf(value), place === null ? false : undefined);
    if (!named.success) return null;
    const { repo, number } = named.data;
    return (
      <div data-merge-card-of={`${repo}#${number}`} ref={box}>
        {place === null || !(near || onActOf(value) !== undefined) ? (
          <p className="m-0 text-meta text-muted">
            {repo} #{number}
          </p>
        ) : (
          <PlacedCard
            client={client}
            number={number}
            onAct={onActOf(value)}
            onStands={standsOf(value)}
            place={place}
            repo={repo}
          />
        )}
      </div>
    );
  };
