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
 * - WHO made it is the ferret the daemon took from the session credential, or "not known". Nothing here reads a file.
 *
 * The client is the shell's BACKGROUND client for this machine: it never raises a passkey prompt by itself.
 */
import { type BackgroundViewProps, type RequestCard, type RequestKind, useRegisterRequestKind } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { useMemo, useState } from 'react';
import { ConfigChanged } from '../../contract/index.ts';
import type { KernelClient } from '../lib/client.ts';
import { type ConfigPending, confirmHeld, discardHeld, readConfigStatus } from './api.ts';

/** What the card did last. */
type Doing =
  | { readonly status: 'idle' }
  | { readonly status: 'busy'; readonly act: 'allow' | 'refuse' }
  | { readonly status: 'failed'; readonly sentence: string };

/** Who made the edit, in the card's words. */
export const madeByWords = (madeBy: string | undefined, withOwnSave?: true): string =>
  madeBy === undefined
    ? "Who made it is not known: it was made outside Ferretry's agent door, or before this daemon last started."
    : `Made by the ferret :${madeBy}${withOwnSave === true ? ', and your own save' : ''}.`;

/** One held edit: what it changes, who made it, and the two acts. */
export function HeldChangeCard({
  client,
  pending,
  onDone,
  onRefresh,
}: {
  readonly client: KernelClient;
  readonly pending: ConfigPending;
  readonly onDone: () => void;
  readonly onRefresh: () => void;
}) {
  const [doing, setDoing] = useState<Doing>({ status: 'idle' });
  const decide = (act: 'allow' | 'refuse'): void => {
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
        {madeByWords(pending.madeBy, pending.withOwnSave)}
      </p>
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="primary"
          className="min-h-[44px]"
          data-held-change-allow=""
          disabled={busy}
          onClick={() => decide('allow')}
        >
          {doing.status === 'busy' && doing.act === 'allow' ? 'Allowing…' : 'Allow'}
        </Button>
        <Button
          type="button"
          className="min-h-[44px]"
          data-held-change-refuse=""
          disabled={busy}
          onClick={() => decide('refuse')}
        >
          {doing.status === 'busy' && doing.act === 'refuse' ? 'Refusing…' : 'Refuse'}
        </Button>
      </span>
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

/** One held edit as a card of the Requests modal. */
export function heldChangeCard(client: KernelClient, pending: ConfigPending): RequestCard {
  const key = `config-held:${pending.path}@${pending.etag}`;
  const raisedAt = firstSeen.get(key) ?? new Date().toISOString();
  firstSeen.set(key, raisedAt);
  return {
    key,
    ...(pending.ask === undefined ? {} : { ask: pending.ask }),
    pending: true,
    rank: 1,
    raisedAt,
    title: `Held change to ${pending.path}`,
    render: ({ onDone, onRefresh }) => (
      <HeldChangeCard client={client} pending={pending} onDone={onDone} onRefresh={onRefresh} />
    ),
  };
}

/** The kind over one machine's client. */
export function heldChangeKind(client: KernelClient): RequestKind {
  return {
    list: async () => (await readConfigStatus(client)).pending.map(pending => heldChangeCard(client, pending)),
    subscribe: changed => client.subscribe?.(ConfigChanged, changed) ?? (() => undefined),
  };
}

/** Mounted once per paired machine (`shell.background`): gives that machine's held changes to the Requests modal. Draws nothing. */
export function HeldChangeSource({ daemon, client }: BackgroundViewProps) {
  const kind = useMemo(() => heldChangeKind(client), [client]);
  useRegisterRequestKind(daemon, 'config-held', kind);
  return null;
}
