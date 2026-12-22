/**
 * THE KERNEL'S REQUEST KIND (`config-held`): how an edit that loosens what the machine allows, and is held for the owner,
 * joins the one Requests modal that Asks owns. The daemon raised a Request for it (`held-requests.ts`); this is the card
 * that ACTS on it, because THE ASK APPROVES NOTHING: answering the agenda item changes no file.
 *
 * - THE LIST is the machine's own held edits (`GET /v1/config/status`, a quiet read), so a card is the edit as it is now,
 *   in the daemon's own sentences; a change is a `kernel.config-changed` frame.
 * - ALLOW is `POST /v1/config/confirm {path, etag}`: exactly the Gate check and `loosen-config` passkey Settings › Files
 *   gets (the shell raises the passkey around the call). REFUSE is `POST /v1/config/discard {path, etag}`.
 * - A STALE etag (the edit moved after it was read) is said, and the card reads again.
 * - WHO made it is one sentence the daemon wrote (the ferret by callsign, from the session credential, or "not known").
 * - AN EDIT THAT MOVED UNDER THE CARD cannot ride on a look at the old one: when the etag of a path differs from the one
 *   first shown here, the card says it was edited since you opened it, keeps Allow off until the owner has looked at it
 *   again (an explicit press, never the card's own re-read), and links the file in Settings › Files. A sentence without a
 *   value ("changed Codex hooks") stands for any text, so only an etag the owner has looked at is ever confirmed.
 * Nothing here reads a file.
 *
 * The client is the shell's BACKGROUND client for this machine: it never raises a passkey prompt by itself.
 */
import {
  type BackgroundViewProps,
  daemonSettingsHref,
  type RequestCard,
  type RequestKind,
  useOptionalRouter,
  useRegisterRequestKind,
} from '@ferretry/app';
import { Button, RouteLink } from '@ferretry/app/ui';
import { useMemo, useState } from 'react';
import { ConfigChanged } from '../../contract/index.ts';
import type { KernelClient } from '../lib/client.ts';
import { type ConfigPending, confirmHeld, discardHeld, readConfigStatus } from './api.ts';

/** What the card did last. */
type Doing =
  | { readonly status: 'idle' }
  | { readonly status: 'busy'; readonly act: 'allow' | 'refuse' }
  | { readonly status: 'failed'; readonly sentence: string };

/** Who made the edit when the daemon did not say (a daemon that names no author, a card read before one was known). */
export const UNKNOWN_AUTHOR =
  "Who made it is not known: it was made outside Ferretry's agent door, or before this daemon last started.";

/** What the card says when the change moved after it was first shown. */
export const EDITED_WORDS =
  'This change was edited since you opened it. Look at it again before you decide: Allow and Refuse stay off until you do.';

/** What Refuse drops besides the loosening the card names: the whole waiting version goes, so a save that waits with it goes too. */
export const REFUSE_ALSO_DROPS =
  'Refuse puts back the version in effect (or removes the file, if no version of it was in effect). This also drops everything else saved in this file since then.';

/** One held edit: what it changes, who made it, and the two acts. */
export function HeldChangeCard({
  client,
  pending,
  edited = false,
  reviewTo,
  onLooked,
  onDone,
  onRefresh,
}: {
  readonly client: KernelClient;
  readonly pending: ConfigPending;
  /** The edit under this path moved since it was first shown: Allow waits for an explicit look. */
  readonly edited?: boolean;
  /** Settings › Files for this machine: where the owner reads the file itself. */
  readonly reviewTo?: string;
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
    void (act === 'allow' ? confirmHeld(client, pending) : discardHeld(client, pending)).then(sentence => {
      if (sentence === null) {
        setDoing({ status: 'idle' });
        onDone();
        return;
      }
      setDoing({ status: 'failed', sentence });
      // The edit moved or was decided elsewhere: the host reads the list again, so the card shows what waits now.
      onRefresh();
    });
  };
  const busy = doing.status === 'busy';
  return (
    <section className="flex min-w-0 flex-col gap-3" data-held-change={pending.path}>
      <p className="m-0 break-words text-ui leading-base text-fg">
        A change to <strong>{pending.path}</strong> loosens what this machine allows, so it is held. The earlier version
        stays in effect until you decide.
      </p>
      <ul className="m-0 flex list-disc flex-col gap-0.5 pl-6">
        {pending.changes.map(change => (
          <li key={change} className="break-words text-ui leading-base text-fg">
            {change}
          </li>
        ))}
      </ul>
      <p className="m-0 break-words text-cell leading-base text-fg-muted" data-held-change-author="">
        {pending.madeByLine ?? UNKNOWN_AUTHOR}
      </p>
      {edited ? (
        <p className="m-0 break-words text-ui leading-base text-err" role="alert" data-held-change-edited="">
          {EDITED_WORDS}
        </p>
      ) : null}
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
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="primary"
          className="min-h-[44px]"
          data-held-change-allow=""
          disabled={busy || !mayDecide}
          onClick={() => decide('allow')}
        >
          {doing.status === 'busy' && doing.act === 'allow' ? 'Allowing…' : 'Allow'}
        </Button>
        <Button
          type="button"
          className="min-h-[44px]"
          data-held-change-refuse=""
          disabled={busy || !mayDecide}
          onClick={() => decide('refuse')}
        >
          {doing.status === 'busy' && doing.act === 'refuse' ? 'Refusing…' : 'Refuse'}
        </Button>
      </span>
      <p className="m-0 break-words text-cell leading-base text-fg-muted" data-held-change-refuse-drops="">
        {REFUSE_ALSO_DROPS}
      </p>
      {doing.status === 'failed' ? (
        <span role="alert" className="min-w-0 break-words text-cell leading-base text-err" data-held-change-failed="">
          {doing.sentence}
        </span>
      ) : null}
    </section>
  );
}

/** When each held edit was first seen here, so the host orders cards newest first and a re-read does not reshuffle them. */
const firstSeen = new Map<string, string>();
/**
 * The etag of each path the owner has been shown (or has looked at again). A card whose etag differs is an edit that moved
 * after it was first shown. Kept per page load, bounded by the files a machine declares.
 */
const shownEtag = new Map<string, string>();

/** One held edit as a card of the Requests modal. `reviewTo` is Settings › Files on this machine. */
export function heldChangeCard(client: KernelClient, pending: ConfigPending, reviewTo?: string): RequestCard {
  const key = `config-held:${pending.path}@${pending.etag}`;
  const raisedAt = firstSeen.get(key) ?? new Date().toISOString();
  firstSeen.set(key, raisedAt);
  const first = shownEtag.get(pending.path);
  if (first === undefined) shownEtag.set(pending.path, pending.etag);
  const edited = first !== undefined && first !== pending.etag;
  return {
    key,
    ...(pending.ask === undefined ? {} : { ask: pending.ask }),
    pending: true,
    rank: 1,
    raisedAt,
    title: `Held change to ${pending.path}`,
    render: ({ onDone, onRefresh }) => (
      <HeldChangeCard
        client={client}
        pending={pending}
        edited={edited}
        {...(reviewTo === undefined ? {} : { reviewTo })}
        onLooked={etag => void shownEtag.set(pending.path, etag)}
        onDone={onDone}
        onRefresh={onRefresh}
      />
    ),
  };
}

/** The kind over one machine's client. */
export function heldChangeKind(client: KernelClient, daemon?: string): RequestKind {
  const reviewTo = daemon === undefined ? undefined : daemonSettingsHref(daemon, 'kernel', 'files');
  return {
    list: async () => {
      const held = (await readConfigStatus(client)).pending;
      const cards = held.map(pending => heldChangeCard(client, pending, reviewTo));
      // What is no longer held is forgotten, so neither map grows with the edits a long-open page has seen.
      const keys = new Set(cards.map(card => card.key));
      for (const key of [...firstSeen.keys()]) if (!keys.has(key)) firstSeen.delete(key);
      const paths = new Set(held.map(pending => pending.path));
      for (const path of [...shownEtag.keys()]) if (!paths.has(path)) shownEtag.delete(path);
      return cards;
    },
    subscribe: changed => client.subscribe?.(ConfigChanged, changed) ?? (() => undefined),
  };
}

/** Mounted once per paired machine (`shell.background`): gives that machine's held changes to the Requests modal. Draws nothing. */
export function HeldChangeSource({ daemon, client }: BackgroundViewProps) {
  const kind = useMemo(() => heldChangeKind(client, daemon), [client, daemon]);
  useRegisterRequestKind(daemon, 'config-held', kind);
  return null;
}
