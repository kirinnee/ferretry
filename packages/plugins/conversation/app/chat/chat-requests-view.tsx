/**
 * THE REQUESTS OF A FERRET, DRAWN BETWEEN THE MESSAGES OF ITS CHAT. One card per Request through the same seam as the window, an item and a list
 * (`RequestHere`, surface `chat`): the card itself where its kind may be drawn whole outside the window, "Open the request" where not, and a quiet line,
 * from the machine's own record, once it is over. A press here is the same press as in the window; the window never opens over a card that stands in sight.
 */
import type { FerretRequest } from '@ferretry/core-asks/contract/v2';
import { SAID_WORDS } from '@ferretry/core-asks/contract/v2';
import { expectRequestOnScreen, RequestHere, RequestLine, useRequestFeed } from '@ferretry/app';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type ChatRequestRows, readChatRequests } from './chat-requests-read.ts';
import type { ChatRequestPlan } from './chat-requests-plan.ts';

interface Place {
  readonly daemon: string;
  readonly plan: ChatRequestPlan;
  /** Reads this ferret's Requests again (a press here counted). */
  readonly refresh: () => void;
}

const ChatRequestsContext = createContext<Place | null>(null);

export function ChatRequestsProvider({
  daemon,
  plan,
  refresh,
  children,
}: {
  readonly daemon: string;
  readonly plan: ChatRequestPlan;
  readonly refresh: () => void;
  readonly children: ReactNode;
}) {
  const place = useMemo(() => ({ daemon, plan, refresh }), [daemon, plan, refresh]);
  return <ChatRequestsContext.Provider value={place}>{children}</ChatRequestsContext.Provider>;
}

/** The person's own clock, short. */
const clockOf = (at: string): string | undefined => {
  const time = new Date(at);
  return Number.isNaN(time.getTime())
    ? undefined
    : time.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};

function ChatRequest({ request }: { readonly request: FerretRequest }) {
  const place = useContext(ChatRequestsContext);
  if (place === null) return null;
  const { ended } = request;
  const over =
    request.state === 'open' || ended === undefined ? undefined : (
      <RequestLine title={request.title} words={SAID_WORDS[ended.said]} who={ended.by} when={clockOf(ended.at)} />
    );
  return (
    <div className="fy-chat-request" data-chat-request={request.id}>
      <RequestHere ask={request.id} daemon={place.daemon} over={over} onAnswered={place.refresh} surface="chat" />
    </div>
  );
}

/** The Requests that lie right after this row. */
export function ChatRequestsAfter({ id }: { readonly id: string }) {
  const place = useContext(ChatRequestsContext);
  const here = place?.plan.after.get(id);
  if (here === undefined) return null;
  return (
    <>
      {here.map(request => (
        <ChatRequest key={request.id} request={request} />
      ))}
    </>
  );
}

/** What lies above the first row (and the line that says older ones are not laid out). */
export function ChatRequestsTop() {
  const place = useContext(ChatRequestsContext);
  if (place === null || (place.plan.top.length === 0 && place.plan.older === undefined)) return null;
  return (
    <>
      {place.plan.older === undefined ? null : (
        <p className="m-0 text-cell text-fg-soft" data-chat-requests-older="" role="status">
          {place.plan.older}
        </p>
      )}
      {place.plan.top.map(request => (
        <ChatRequest key={request.id} request={request} />
      ))}
    </>
  );
}

/**
 * The ferret's own Requests, read when its chat opens and again only when one of them changes in the machine's list or a press here counted: never on a
 * timer. A read that fails keeps what the chat last had.
 */
export function useChatRequests(
  client: Pick<PluginClient, 'call'>,
  daemon: string,
  ferret: string,
): { readonly rows: ChatRequestRows | undefined; readonly refresh: () => void } {
  const feed = useRequestFeed(daemon);
  const signature = (feed?.cards ?? [])
    .filter(card => card.from === ferret)
    .map(card => `${card.key}@${card.version ?? ''}:${String(card.pending)}`)
    .sort()
    .join('|');
  // The chat is the page in front: a Request of this ferret that just came is coming to it, so the window waits for it a moment instead of standing over the chat.
  const comingAsks = (feed?.cards ?? [])
    .filter(card => card.from === ferret && card.pending && card.ask !== undefined)
    .map(card => card.ask as string)
    .sort()
    .join(',');
  useEffect(() => {
    if (comingAsks === '') return undefined;
    const leaves = comingAsks.split(',').map(ask => expectRequestOnScreen(daemon, ask));
    return () => {
      for (const leave of leaves) leave();
    };
  }, [daemon, comingAsks]);
  const [rows, setRows] = useState<ChatRequestRows | undefined>(undefined);
  const [again, setAgain] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `signature` and `again` are what make a new read.
  useEffect(() => {
    let alive = true;
    void readChatRequests(client, ferret).then(
      read => {
        if (alive) setRows(read);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [client, ferret, signature, again]);
  const refresh = useMemo(() => () => setAgain(count => count + 1), []);
  return { rows, refresh };
}
