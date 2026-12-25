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
  type RequestCard,
  type RequestKind,
  useOptionalRouter,
  usePasskeyAsk,
  useRegisterRequestKind,
} from '@ferretry/app';
import { Button, RouteLink } from '@ferretry/app/ui';
import { useMemo, useState } from 'react';
import { ConfigChanged } from '../../contract/index.ts';
import type { KernelClient } from '../lib/client.ts';
import { type ConfigIssue, type ConfigPending, confirmHeld, discardHeld, readConfigStatus } from './api.ts';
import { ConfigIssueList } from './config-issue-list.tsx';

/** What the card did last. */
type Doing =
  | { readonly status: 'idle' }
  | { readonly status: 'busy'; readonly act: 'allow' | 'refuse' }
  | { readonly status: 'done'; readonly act: 'allow' | 'refuse' }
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

/**
 * What the card says when no passkey was confirmed: nothing was sent, so the edit still waits. The prompt may have been dismissed or
 * never have opened, so the words blame nobody.
 */
export const NOT_CONFIRMED = 'No passkey was confirmed, so this change still waits.';

/** How long the card says what was decided before the window closes by itself. */
const DECIDED_STAYS_MS = 3_000;

/** The shell's passkey prompt for putting one held edit into effect: `true` once the person confirmed. */
export type AskPasskey = (pending: ConfigPending) => Promise<boolean>;

/** One line: a line break, tab or other control character inside a name becomes a space, runs of spaces become one. */
const flatLine = (text: string): string =>
  [...text]
    .map(char => {
      const code = char.codePointAt(0) ?? 0;
      return code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 ? ' ' : char;
    })
    .join('')
    .replace(/ {2,}/gu, ' ')
    .trim();

/** The most characters the words of a passkey prompt hold. */
const ACT_WORDS_MAX = 256;

/**
 * What the passkey prompt says it is for: the held change's OWN sentences (the ones the card draws), never a path. Each sentence is
 * flattened to one line (a line break or control character inside a name becomes a space), and only WHOLE sentences are kept up to
 * ${ACT_WORDS_MAX} characters; a first sentence that alone is too long is cut with an ellipsis. This prompt is not bound to one staged
 * id, so it never says "exactly": the dialog says that by itself, only when it is bound.
 */
export function heldChangeAct(pending: ConfigPending): string {
  const lead = 'put this change into effect';
  const sentences = pending.changes.map(sentence => flatLine(sentence)).filter(sentence => sentence !== '');
  const [first, ...rest] = sentences;
  if (first === undefined) return lead;
  let act = `${lead}: ${first}`;
  if (act.length > ACT_WORDS_MAX) return `${act.slice(0, ACT_WORDS_MAX - 1)}…`;
  for (const sentence of rest) {
    const next = `${act} ${sentence}`;
    if (next.length > ACT_WORDS_MAX) break;
    act = next;
  }
  return act;
}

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
    const allow = async (): Promise<string | null> =>
      askPasskey === undefined || (await askPasskey(pending)) ? await confirmHeld(client, pending) : NOT_CONFIRMED;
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
  // Decided: nothing waits any more, so nothing is left to press.
  if (doing.status === 'done')
    return (
      <p
        className="m-0 break-words text-ui font-semibold leading-base text-ok"
        role="status"
        data-held-change-decided={doing.act}
      >
        {doing.act === 'refuse'
          ? 'Refused. The earlier version stays in effect.'
          : `${pending.removal === true ? 'The removal of' : 'The change to'} ${pending.path} is in effect now.`}
      </p>
    );
  return (
    <section className="flex min-w-0 flex-col gap-3" data-held-change={pending.path}>
      <p className="m-0 break-words text-ui leading-base text-fg">
        {pending.removal === true ? 'The removal of ' : 'A change to '}
        <strong>{pending.path}</strong> loosens what this machine allows, so it is held. The earlier version stays in
        effect until you decide.
      </p>
      <ul className="m-0 flex list-disc flex-col gap-0.5 pl-6">
        {pending.changes.map(change => (
          <li key={change} className="break-words text-ui leading-base text-fg">
            {change}
          </li>
        ))}
      </ul>
      {warnings.length === 0 ? null : <ConfigIssueList issues={warnings} />}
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
    rank: 1,
    raisedAt,
    title: `Held change to ${pending.path}`,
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
export function heldChangeKind(client: KernelClient, daemon?: string, askPasskey?: AskPasskey): RequestKind {
  const reviewTo = daemon === undefined ? undefined : daemonSettingsHref(daemon, 'kernel', 'files');
  return {
    list: async () => {
      const status = await readConfigStatus(client);
      return status.pending.map(pending =>
        heldChangeCard(
          client,
          pending,
          reviewTo,
          daemon,
          askPasskey,
          status.issues.filter(issue => issue.severity === 'warning' && issue.path === pending.path),
        ),
      );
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
        : async pending =>
            // A prompt that broke confirmed nothing: the card says so and stays usable.
            await ask(daemon, { actId: 'loosen-config', act: heldChangeAct(pending) }).catch(() => false),
    [ask, daemon],
  );
  const kind = useMemo(() => heldChangeKind(client, daemon, askPasskey), [client, daemon, askPasskey]);
  useRegisterRequestKind(daemon, 'config-held', kind);
  return null;
}
