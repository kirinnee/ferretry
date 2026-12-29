/**
 * THE KERNEL'S REQUEST KIND (`config-held`): how an edit that loosens what the machine allows, and is held for the owner,
 * joins the one Requests modal that Asks owns. The daemon raised a Request for it (`held-requests.ts`); this is the card
 * that ACTS on it, because THE ASK APPROVES NOTHING: answering the agenda item changes no file.
 *
 * - THE LIST is the machine's own held edits (`GET /v1/config/status`, a quiet read), so a card is the edit as it is now,
 *   in the daemon's own sentences; a change is a `kernel.config-changed` frame.
 * - ALLOW is `POST /v1/config/confirm {path, etag}`: exactly the Gate check and `loosen-config` passkey Settings › Files
 *   gets. The passkey is asked for right after the press and before anything is sent, through the shell's one prompt
 *   (`usePasskeyAsk`), because this card's client can not ask (below); a prompt that is dismissed sends nothing. REFUSE is `POST /v1/config/discard {path, etag}`.
 * - A STALE etag (the edit moved after it was read) is said, and the card reads again.
 * - WHO made it is one sentence the daemon wrote (the ferret by callsign, from the session credential, or "not known").
 * - AN EDIT THAT MOVED UNDER THE CARD cannot ride on a look at the old one: when the etag OR the sentences of a path differ
 *   from the ones first shown here, the card says it was edited since you opened it, keeps Allow off until the owner has
 *   looked at it again (an explicit press, never the card's own re-read), and links the file in Settings › Files. A sentence
 *   without a value ("changed Codex hooks") stands for any text, so only an etag the owner has looked at is ever confirmed.
 *   What was first shown is remembered per MACHINE and path ({@link seenEdits}), is never forgotten because a read does not
 *   list it (the edit may be swapped through a moment when nothing is held), and goes only when the owner's own Allow or
 *   Refuse on this card succeeds.
 * Nothing here reads a file.
 *
 * The client is the shell's BACKGROUND client for this machine: it never raises a passkey prompt by itself, so a paired device's
 * Allow was always refused before the card asked for the passkey itself.
 */
import {
  type BackgroundViewProps,
  daemonSettingsHref,
  publishHeldFiles,
  RequestButtons,
  type RequestCard,
  type RequestKind,
  useOptionalRouter,
  usePasskeyAsk,
  useRegisterRequestKind,
} from '@ferretry/app';
import { Button, RouteLink } from '@ferretry/app/ui';
import { useEffect, useMemo, useState } from 'react';
import { ConfigChanged } from '../../contract/index.ts';
import type { KernelClient } from '../lib/client.ts';
import { type ConfigIssue, type ConfigPending, discardHeld, readConfigStatus, tryConfirmHeld } from './api.ts';
import { cannotBeAllowedHere } from './cannot-allow.ts';
import { ConfigIssueList } from './config-issue-list.tsx';
import { allowWords, askedBy, questionOf, titleSaysIt } from './held-change-words.ts';
import { type AskSetPasskey, heldSetCard, type Mark } from './held-set-request.tsx';

/** What the card did last. */
type Doing =
  | { readonly status: 'idle' }
  | { readonly status: 'busy'; readonly act: 'allow' | 'refuse' }
  | { readonly status: 'done'; readonly act: 'allow' | 'refuse' }
  | { readonly status: 'failed'; readonly sentence: string };

/** Who made the edit when the daemon did not say (a daemon that names no author, a card read before one was known). */
export const UNKNOWN_AUTHOR =
  "Who made it is not known: it was made outside Ferretry's agent door, or before this daemon last started.";

/** The one line in sight (not folded) about what No also does; the whole sentence stands under Details. */
export const NO_ALSO_TAKES_BACK = 'No also takes back everything else saved in this file since.';

/**
 * Whether the card KNOWS that nothing else is in the waiting version: only the daemon can say so (`alone`: its claim of this write is
 * known and nothing waited in the file when it began). Who made the edit is no proof: a ferret may have written over the person's own save
 * or another ferret's edit, and the person's own save may sit over another of theirs. Without the word (an older daemon, a restart) the
 * line stands in sight.
 */
const knowsNoLaterChange = (pending: ConfigPending): boolean => pending.alone === true;

/** What the card says when the change moved after it was first shown. */
export const EDITED_WORDS =
  'This change was edited since you opened it. Look at it again before you decide: Allow and No stay off until you do.';

/** What Refuse drops besides the loosening the card names: the whole waiting version goes, so a save that waits with it goes too. */
export const REFUSE_ALSO_DROPS =
  'Refuse puts back the version in effect (or removes the file, if no version of it was in effect). This also drops everything else saved in this file since then.';

/**
 * What the card says when no passkey was confirmed: nothing was sent, so the edit still waits. The prompt may have been dismissed or
 * never have opened, so the words blame nobody.
 */
export const NOT_CONFIRMED = 'No passkey was confirmed, so this change still waits.';

/** How long the card says what was decided before the window closes by itself. */
const DECIDED_STAYS_MS = 3_000;

/** After Allow: short. The program does not know which file takes hold at once and which only after a start, so it says the safe thing. */
const SAVED_SAYS = 'Saved. Some changes count only after a restart.';

/** The shell's passkey prompt for putting one held edit into effect: `true` once the person confirmed. */
export type AskPasskey = (path: string) => Promise<boolean>;

/** One held edit: what it changes, who made it, and the two acts. */
export function HeldChangeCard({
  client,
  pending,
  edited = false,
  warnings = [],
  reviewTo,
  askPasskey,
  onLooked,
  onDone,
  onRefresh,
}: {
  readonly client: KernelClient;
  readonly pending: ConfigPending;
  /** The edit under this path moved since it was first shown: Allow waits for an explicit look. */
  readonly edited?: boolean;
  /** What the file's check warns about (a setting that is not in effect): seen beside the yes, never after it. */
  readonly warnings?: readonly ConfigIssue[];
  /** Settings › Files for this machine: where the owner reads the file itself. */
  readonly reviewTo?: string;
  /** Asks for the passkey Allow needs; absent where nothing can ask, and the daemon then decides by itself. */
  readonly askPasskey?: AskPasskey;
  /** The owner pressed "I have looked at it again" (or followed Review): this etag is now the one they have seen. */
  readonly onLooked?: (etag: string) => void;
  readonly onDone: () => void;
  readonly onRefresh: () => void;
}) {
  const router = useOptionalRouter();
  const [doing, setDoing] = useState<Doing>({ status: 'idle' });
  const [looked, setLooked] = useState(false);
  // A changed edit is decided only after a look: Allow must not confirm, nor Refuse drop, a version nobody saw.
  const mayDecide = !edited || looked;
  const decide = (act: 'allow' | 'refuse'): void => {
    if (!mayDecide) return;
    setDoing({ status: 'busy', act });
    // The yes is tried FIRST: the machine says whether a minute that a passkey already began covers it. Only a refusal that wants the passkey opens the
    // prompt, once, and the same yes is then sent once more.
    const allow = async (): Promise<string | null> => {
      const first = await tryConfirmHeld(client, pending);
      if (first.kind === 'done') return null;
      if (first.kind === 'failed') return first.sentence;
      if (askPasskey === undefined || !(await askPasskey(pending.path))) return NOT_CONFIRMED;
      const again = await tryConfirmHeld(client, pending);
      return again.kind === 'done' ? null : again.kind === 'failed' ? again.sentence : NOT_CONFIRMED;
    };
    void (act === 'allow' ? allow() : discardHeld(client, pending)).then(sentence => {
      if (sentence === null) {
        setDoing({ status: 'done', act });
        onDone();
        return;
      }
      setDoing({ status: 'failed', sentence });
      // The edit moved or was decided elsewhere: the host reads the list again, so the card shows what waits now.
      onRefresh();
    });
  };
  const busy = doing.status === 'busy';
  // The daemon's own words say it cannot be allowed here: no Allow (it would ask the passkey and be refused), Refuse alone.
  const noAllow = cannotBeAllowedHere(pending.changes);
  // A No that may drop more than the card names is no harmless answer: it waits for the end of the card as the yes does.
  const noAtOnce = knowsNoLaterChange(pending);
  // Decided: nothing waits any more, so nothing is left to press.
  if (doing.status === 'done')
    return (
      <p
        className="m-0 break-words text-ui font-semibold leading-base text-ok"
        role="status"
        data-held-change-decided={doing.act}
      >
        {doing.act === 'refuse' ? 'Refused. The earlier version stays in effect.' : SAVED_SAYS}
      </p>
    );
  return (
    <section className="flex min-w-0 flex-col gap-3" data-held-change={pending.path}>
      <p className="m-0 break-words text-cell leading-base text-fg-muted" data-held-change-asked="">
        {askedBy(pending)}
      </p>
      {titleSaysIt(pending) ? null : (
        <ul className="m-0 flex list-disc flex-col gap-0.5 pl-6" data-held-change-list="">
          {pending.changes.map(change => (
            <li key={change} className="break-words text-ui leading-base text-fg">
              {change}
            </li>
          ))}
        </ul>
      )}
      {warnings.length === 0 ? null : <ConfigIssueList issues={warnings} />}
      {edited ? (
        <p className="m-0 break-words text-ui leading-base text-err" role="alert" data-held-change-edited="">
          {EDITED_WORDS}
        </p>
      ) : null}
      {edited && !looked ? (
        <Button
          type="button"
          className="min-h-[44px]"
          data-held-change-looked=""
          onClick={() => {
            setLooked(true);
            onLooked?.(pending.etag);
          }}
        >
          I have looked at the change as it is now
        </Button>
      ) : null}
      {knowsNoLaterChange(pending) ? null : (
        <p className="m-0 break-words text-cell leading-base text-fg-muted" data-held-change-refuse-drops="">
          {NO_ALSO_TAKES_BACK}
        </p>
      )}
      <details className="min-w-0" data-held-change-details="">
        <summary className="cursor-pointer text-cell text-fg-muted">Details</summary>
        <div className="mt-2 flex flex-col gap-2">
          <p className="m-0 break-words text-cell leading-base text-fg">
            File: <strong>{pending.path}</strong>
            {pending.removal === true ? ' (to be removed)' : ''}
          </p>
          <ul className="m-0 flex list-disc flex-col gap-0.5 pl-6" data-held-change-exact="">
            {pending.changes.map(change => (
              <li key={change} className="break-words text-cell leading-base text-fg">
                {change}
              </li>
            ))}
          </ul>
          <p className="m-0 break-words text-cell leading-base text-fg-muted" data-held-change-author="">
            {pending.madeByLine ?? UNKNOWN_AUTHOR}
          </p>
          <p className="m-0 break-words text-cell leading-base text-fg-muted">{REFUSE_ALSO_DROPS}</p>
          {reviewTo === undefined ? null : (
            <RouteLink
              to={reviewTo}
              className="w-fit text-cell text-accent"
              data-held-change-review=""
              onNavigate={to => {
                setLooked(true);
                onLooked?.(pending.etag);
                router?.navigate(to);
              }}
            >
              Review {pending.path} in Settings › Files
            </RouteLink>
          )}
        </div>
      </details>
      {/* Sticky: on a short screen (a phone with its keyboard open) the buttons stay in sight while the text scrolls under them. */}
      <RequestButtons
        says={
          doing.status === 'failed' ? (
            <span
              role="alert"
              className="min-w-0 break-words text-cell leading-base text-err"
              data-held-change-failed=""
            >
              {doing.sentence}
            </span>
          ) : null
        }
      >
        {look => (
          <span
            className="sticky bottom-0 z-10 flex min-w-0 flex-wrap items-center gap-2 border-t border-border-soft bg-surface py-2"
            data-held-change-actions=""
          >
            {noAllow && !(look && !noAtOnce)
              ? null
              : (look ?? (
                  <Button
                    type="button"
                    variant="primary"
                    className="min-h-[44px]"
                    data-held-change-allow=""
                    disabled={busy || !mayDecide}
                    onClick={() => decide('allow')}
                  >
                    {doing.status === 'busy' && doing.act === 'allow' ? 'Allowing…' : allowWords(pending)}
                  </Button>
                ))}
            {look && !noAtOnce ? null : (
              <Button
                type="button"
                {...(noAllow ? { variant: 'primary' as const } : {})}
                className="min-h-[44px]"
                data-held-change-refuse=""
                data-request-at-once={noAtOnce ? '' : undefined}
                disabled={busy || !mayDecide}
                onClick={() => decide('refuse')}
              >
                {doing.status === 'busy' && doing.act === 'refuse' ? 'Saying no…' : 'No'}
              </Button>
            )}
          </span>
        )}
      </RequestButtons>
    </section>
  );
}

/** How many entries each memory below keeps; the oldest goes first. */
const MAX_REMEMBERED = 200;

/** What the owner was first shown (or has looked at again) of one held edit. */
export interface SeenEdit {
  readonly etag: string;
  readonly changes: readonly string[];
}

const sameSentences = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((sentence, index) => sentence === b[index]);

/** Whether an edit is not the one that was seen: another etag, or other words (two removals of a file could share an etag). */
export const movedSince = (seen: SeenEdit | undefined, now: SeenEdit): boolean =>
  seen !== undefined && (seen.etag !== now.etag || !sameSentences(seen.changes, now.changes));

/**
 * The edit first shown for each MACHINE and path. It is never pruned by a read that does not list the path (an edit can be
 * swapped through a moment when nothing is held, and another machine's read says nothing of this one): it goes when the
 * owner's own Allow or Refuse succeeds ({@link forget}), or as the oldest of a bounded number.
 */
export function seenEdits(cap: number = MAX_REMEMBERED) {
  const seen = new Map<string, SeenEdit>();
  const keyOf = (daemon: string, path: string): string => `${daemon}\u0000${path}`;
  const put = (daemon: string, path: string, edit: SeenEdit): void => {
    const key = keyOf(daemon, path);
    seen.delete(key);
    seen.set(key, edit);
    for (const old of seen.keys()) {
      if (seen.size <= cap) break;
      seen.delete(old);
    }
  };
  return {
    /** What was first shown for this path on this machine; it remembers `now` when nothing was. */
    first(daemon: string, path: string, now: SeenEdit): SeenEdit | undefined {
      const first = seen.get(keyOf(daemon, path));
      if (first === undefined) put(daemon, path, now);
      return first;
    },
    /** The owner looked at this edit again: it is the one they have seen now. */
    looked: put,
    /** The owner's own Allow or Refuse on this card succeeded. */
    forget(daemon: string, path: string): void {
      seen.delete(keyOf(daemon, path));
    },
    size: (): number => seen.size,
  };
}

/** What the owner has seen, per machine and path, for this page load. */
const seen = seenEdits();

/** When each held edit was first seen here (per machine), so the host orders cards newest first and a re-read does not reshuffle them. */
const firstSeen = new Map<string, string>();

/** The files first drawn together for each machine's maker: a file that comes later has JOINED while the owner was reading. */
const setSeen = new Map<string, Set<string>>();

/** One maker's held files as one card: every file open, one passkey touch for the ticked ones. */
function heldSetCardOf(
  client: KernelClient,
  daemon: string,
  set: string,
  files: readonly ConfigPending[],
  reviewTo: string | undefined,
  askSetPasskey: AskSetPasskey | undefined,
  warnings: readonly ConfigIssue[],
): RequestCard {
  const memory = `${daemon}\u0000config-held-set:${set}`;
  const raisedAt = firstSeen.get(memory) ?? new Date().toISOString();
  firstSeen.delete(memory);
  firstSeen.set(memory, raisedAt);
  const seenHere = setSeen.get(memory) ?? new Set(files.map(file => file.path));
  setSeen.delete(memory);
  setSeen.set(memory, seenHere);
  for (const old of setSeen.keys()) {
    if (setSeen.size <= MAX_REMEMBERED) break;
    setSeen.delete(old);
  }
  const nowOf = (file: ConfigPending) => ({ etag: file.etag, changes: file.changes });
  const markOf = (file: ConfigPending): Mark => {
    if (movedSince(seen.first(daemon, file.path, nowOf(file)), nowOf(file))) return 'edited';
    return seenHere.has(file.path) ? undefined : 'joined';
  };
  const from = files.find(file => file.ferret !== undefined)?.ferret;
  return heldSetCard({
    client,
    set,
    files,
    raisedAt,
    ...(from === undefined ? {} : { from }),
    markOf,
    warnings,
    ...(reviewTo === undefined ? {} : { reviewTo }),
    ...(askSetPasskey === undefined ? {} : { askSetPasskey }),
    onLooked: file => {
      seen.looked(daemon, file.path, nowOf(file));
      seenHere.add(file.path);
    },
    onForgotten: () => {
      for (const file of files) seen.forget(daemon, file.path);
      setSeen.delete(memory);
      firstSeen.delete(memory);
    },
  });
}

/** One held edit as a card of the Requests modal. `reviewTo` is Settings › Files on this machine. */
export function heldChangeCard(
  client: KernelClient,
  pending: ConfigPending,
  reviewTo?: string,
  daemon: string = '',
  askPasskey?: AskPasskey,
  warnings: readonly ConfigIssue[] = [],
): RequestCard {
  const key = `config-held:${pending.path}@${pending.etag}`;
  const memory = `${daemon}\u0000${key}`;
  const raisedAt = firstSeen.get(memory) ?? new Date().toISOString();
  firstSeen.delete(memory);
  firstSeen.set(memory, raisedAt);
  for (const old of firstSeen.keys()) {
    if (firstSeen.size <= MAX_REMEMBERED) break;
    firstSeen.delete(old);
  }
  const now = { etag: pending.etag, changes: pending.changes };
  const edited = movedSince(seen.first(daemon, pending.path, now), now);
  return {
    key,
    ...(pending.ask === undefined ? {} : { ask: pending.ask }),
    pending: true,
    ...(pending.ownSave === true ? { own: true as const } : {}),
    // No field, value or code: it may be drawn whole in the asking ferret's chat, on its item and in a list.
    anywhere: true as const,
    ...(pending.ferret === undefined ? {} : { from: pending.ferret }),
    // The key already holds the version (path and etag): a new text under a finger is a new card.
    version: pending.etag,
    rank: 1,
    raisedAt,
    title: questionOf(pending),
    leaveAfterMs: DECIDED_STAYS_MS,
    render: ({ onDone, onRefresh }) => (
      <HeldChangeCard
        client={client}
        pending={pending}
        edited={edited}
        warnings={warnings}
        {...(reviewTo === undefined ? {} : { reviewTo })}
        {...(askPasskey === undefined ? {} : { askPasskey })}
        onLooked={() => seen.looked(daemon, pending.path, now)}
        onDone={() => {
          // Only the owner's own Allow or Refuse on this card ends what was shown of this path.
          seen.forget(daemon, pending.path);
          firstSeen.delete(memory);
          onDone();
        }}
        onRefresh={onRefresh}
      />
    ),
  };
}

/** The kind over one machine's client. */
export function heldChangeKind(
  client: KernelClient,
  daemon?: string,
  askPasskey?: AskPasskey,
  askSetPasskey?: AskSetPasskey,
): RequestKind {
  const reviewTo = daemon === undefined ? undefined : daemonSettingsHref(daemon, 'kernel', 'files');
  let newest = 0;
  return {
    list: async () => {
      const mine = ++newest;
      // Two reads can be out at once and the older one can answer last: only the newest says what waits.
      // A read that fails says nothing: the last answer stands, or a page would take the change for decided.
      const status = await readConfigStatus(client);
      const bySet = new Map<string, ConfigPending[]>();
      for (const pending of status.pending)
        if (pending.set !== undefined) bySet.set(pending.set, [...(bySet.get(pending.set) ?? []), pending]);
      const warningsOf = (path: string) =>
        status.issues.filter(issue => issue.severity === 'warning' && issue.path === path);
      // A maker's files are ONE card when there are two or more; one file stands as it always did.
      const together = (pending: ConfigPending): boolean =>
        pending.set !== undefined && (bySet.get(pending.set)?.length ?? 0) > 1;
      // Every held file with the name of the card that decides it, for the pages' own lines (`WaitsForYourOk`): its ask, or its key
      // when it has none (not raised yet, or a machine whose Agenda is off). The window finds a card by either.
      const held = new Map<string, string>();
      const cardFor = (card: RequestCard, files: readonly ConfigPending[]): RequestCard => {
        for (const file of files) held.set(file.path, card.ask ?? card.key);
        return card;
      };
      const single = status.pending
        .filter(pending => !together(pending))
        .map(pending =>
          cardFor(heldChangeCard(client, pending, reviewTo, daemon, askPasskey, warningsOf(pending.path)), [pending]),
        );
      const sets = [...bySet]
        .filter(([, files]) => files.length > 1)
        .map(([set, files]) =>
          cardFor(
            heldSetCardOf(
              client,
              daemon ?? '',
              set,
              files,
              reviewTo,
              askSetPasskey,
              files.flatMap(file => warningsOf(file.path)),
            ),
            files,
          ),
        );
      if (daemon !== undefined && mine === newest) publishHeldFiles(daemon, held);
      return [...sets, ...single];
    },
    subscribe: changed => client.subscribe?.(ConfigChanged, changed) ?? (() => undefined),
  };
}

/** Mounted once per paired machine (`shell.background`): gives that machine's held changes to the Requests modal. Draws nothing. */
export function HeldChangeSource({ daemon, client }: BackgroundViewProps) {
  const ask = usePasskeyAsk();
  const askPasskey = useMemo<AskPasskey | undefined>(
    () =>
      ask === undefined
        ? undefined
        : async path =>
            // A prompt that broke confirmed nothing: the card says so and stays usable.
            await ask(daemon, { actId: 'loosen-config', act: `put the change to ${path} into effect` }).catch(
              () => false,
            ),
    [ask, daemon],
  );
  const askSetPasskey = useMemo<AskSetPasskey | undefined>(
    () =>
      ask === undefined
        ? undefined
        : async (subject, files) =>
            await ask(daemon, {
              actId: 'loosen-config',
              act: `put ${String(files)} changes into effect together`,
              subject,
            }).catch(() => false),
    [ask, daemon],
  );
  const kind = useMemo(
    () => heldChangeKind(client, daemon, askPasskey, askSetPasskey),
    [client, daemon, askPasskey, askSetPasskey],
  );
  useRegisterRequestKind(daemon, 'config-held', kind);
  useEffect(() => () => publishHeldFiles(daemon, undefined), [daemon]);
  return null;
}
