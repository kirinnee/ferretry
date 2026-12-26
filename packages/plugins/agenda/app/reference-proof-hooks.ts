/**
 * WHAT AGENDA PROVIDES TO A CHAT'S `^A3` (`conversation.reference-proof.attention`, docs/reference-standard.md §6).
 *
 * An ask's id is unique on its MACHINE (core-asks `ids.ts`), so a token proves by ONE read of that ask by id
 * (`GET /v1/agenda/asks/:ask`), whichever ferret raised it: a lead's `^A702` is a link in a sub-ferret's chat. The read is made only
 * for an id a visible text holds (`want`), once per id, and again when the machine says its asks changed; a 404 or a refusal
 * proves nothing and the token stays text, so a caller that may not read the ask learns nothing.
 *
 * The address is the item's own page, `/d/<daemon>/agenda/<ferret>/<ask>`. The page is by ask id: its ferret segment only names
 * the conversation drawn under it, so it is the ferret that raised the ask, else the chat the token was clicked in. A click is an
 * in-app navigation (a running call goes on, and Back returns to the chat). A TOPIC is read, not answered: its name in a chat shows it in that
 * chat's Topic tab, and only where there is no such tab does it open by address.
 */

import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import {
  type AppHookContext,
  type AppHookProviders,
  type ReferenceProof,
  type ReferenceProofScope,
  showTopicHere,
  whenFeedReturns,
} from '@ferretry/app';
import type { AgendaCall } from './lib/agenda-call.ts';
import { askTargetPath } from './lib/agenda-link.ts';
import { readAsk } from './lib/ask-find.ts';
import type { DaemonId } from './lib/machine.ts';

/** The most ids one machine's proof holds at once: a transcript cites a handful, never thousands. */
const MOST_IDS = 500;

type Held =
  | { readonly there: true; readonly from: string | undefined; readonly topic: boolean }
  | { readonly there: false };

interface ProofClient extends AgendaCall {
  readonly subscribe?: (
    event: typeof AsksChangedV2,
    listener: (change: { readonly ask?: string }) => void,
  ) => () => void;
  readonly feed?: Parameters<typeof whenFeedReturns>[0];
}

const ferretOf = (ask: {
  readonly from?: string | undefined;
  readonly about: { readonly kind: string; readonly ref?: string };
}) => ask.from ?? (ask.about.kind === 'ferret' ? ask.about.ref : undefined);

/** One daemon's proof of its asks. `showTopic` is how a topic is shown beside the chat (the shell's; a test hands its own). */
export const attentionProof = (
  client: ProofClient,
  daemon: string,
  showTopic: typeof showTopicHere = showTopicHere,
): ReferenceProof => {
  const listeners = new Set<() => void>();
  const held = new Map<string, Held>();
  const wanted = new Set<string>();
  const inFlight = new Set<string>();
  /** An ask whose change arrived while it was being read: read once more when that read ends, never dropped. */
  const dirty = new Set<string>();
  let watchers = 0;
  let off: (() => void) | undefined;
  let offLive: (() => void) | undefined;
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const read = (id: string): void => {
    if (inFlight.has(id)) {
      dirty.add(id);
      return;
    }
    inFlight.add(id);
    const done = (): void => {
      inFlight.delete(id);
      if (dirty.delete(id) && wanted.has(id)) read(id);
    };
    readAsk(client, id).then(
      ask => {
        held.set(id, { there: true, from: ferretOf(ask), topic: ask.type === 'topic' });
        notify();
        done();
      },
      (error: unknown) => {
        // Only a missing ask (404) or a refusal (403) says "not there": a lost connection or a failing daemon keeps what was known.
        const status = (error as { readonly status?: number } | undefined)?.status;
        if ((status === 403 || status === 404) && held.get(id)?.there !== false) {
          held.set(id, { there: false });
          notify();
        }
        done();
      },
    );
  };
  const readAll = (): void => {
    for (const id of wanted) read(id);
  };
  /** One ask changed: read that ask when a text holds it. A change that names none is machine-wide: read what is held. */
  const changed = (change: { readonly ask?: string } | undefined): void => {
    const ask = change?.ask;
    if (ask === undefined) readAll();
    else if (wanted.has(ask)) read(ask);
  };
  return {
    scope: 'machine',
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch: () => {
      watchers += 1;
      if (watchers === 1) {
        off = client.subscribe?.(AsksChangedV2, changed);
        // The bus has no memory: when the feed comes live after being away, what it said meanwhile is read again.
        offLive = whenFeedReturns(client.feed)(readAll);
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        watchers -= 1;
        if (watchers === 0) {
          off?.();
          off = undefined;
          offLive?.();
          offLive = undefined;
          wanted.clear();
          dirty.clear();
        }
      };
    },
    want: ids => {
      for (const id of ids) {
        if (wanted.has(id) || wanted.size >= MOST_IDS) continue;
        wanted.add(id);
        read(id);
      }
    },
    prove: (key, scope: ReferenceProofScope) => {
      const answer = held.get(key);
      if (answer === undefined || !answer.there) return undefined;
      // A page needs a ferret to name its conversation: without one there is nowhere to go.
      return answer.from === undefined && scope.ferret === undefined ? undefined : { key, state: 'open' };
    },
    here: (key, scope, opener) => {
      const answer = held.get(key);
      const { ferret } = scope;
      if (answer === undefined || !answer.there || !answer.topic || ferret === undefined) return false;
      // Words in a page laid over the chat: the tab under it would open out of sight.
      if (opener?.closest('[data-overlay-screen]')) return false;
      return showTopic({ daemon, ferret, topic: key });
    },
    href: (key, scope) => {
      const answer = held.get(key);
      if (answer === undefined || !answer.there) return undefined;
      const ferret = answer.from ?? scope.ferret;
      return ferret === undefined ? undefined : askTargetPath(daemon as DaemonId, ferret, key);
    },
  };
};

/** The half's `shell.hooks` for the reference proofs it gives Conversation, over this half's client on that daemon. */
export const referenceProofHooks: AppHookProviders = {
  'conversation.reference-proof.attention': ({ client, daemon }: AppHookContext) =>
    attentionProof(client as unknown as ProofClient, daemon),
};
