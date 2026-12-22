/**
 * THE MESSAGES SECTION OF THE PACK PAGE, self-contained: one component that owns everything about "Who wrote to whom" — whether the
 * fold is open (kept on this device), whether Ferretry's own notices are asked for, and the read itself — so the page that hosts it
 * adds ONE element and no state:
 *
 *   <MessagesSection api={api} live={onScreen && pageVisible} phone={narrow} subject={ferretId} />
 *
 * It reads from the daemon only while the fold is OPEN and `live` (the page is on screen and visible), one request at a time, and
 * arms the next only when the last has finished: a closed section costs the machine nothing.
 */
import type { endpointsClient } from '@ferretry/kernel/manifest';
import { useEffect, useRef, useState } from 'react';
import type { PacksEndpoints } from '../../../contract/index.ts';
import { refusalSentence } from '../../lib/client.ts';
import { oneAtATime } from '../../lib/one-at-a-time.ts';
import { useShellClock } from '../../ui.ts';
import { MessageDiagram, type MessagesRead, messagesOpenPreference } from './message-diagram.tsx';

/** How long after one read finishes the next starts, while the section is open and on screen, in milliseconds. */
const REFRESH_MS = 10_000;
/** How many messages the diagram asks for (the daemon cuts to the newest and says how many it left out). */
const MESSAGES_ASKED = 200;

/** The one route this section reads: the Packs endpoints client, narrowed to it. */
export type MessagesApi = Pick<ReturnType<typeof endpointsClient<typeof PacksEndpoints>>, 'messages'>;

/**
 * The section for one ferret's pack. Everything it holds (the answer, the notices switch) belongs to THAT pack, so the section is
 * keyed by `subject`: another ferret's page starts with nothing of this one's.
 */
export function MessagesSection(props: {
  readonly api: MessagesApi;
  readonly subject: string | undefined;
  readonly live: boolean;
  readonly phone: boolean;
}) {
  return <PackMessagesOf key={props.subject ?? ''} {...props} />;
}

function PackMessagesOf({
  api,
  subject,
  live,
  phone,
}: {
  readonly api: MessagesApi;
  readonly subject: string | undefined;
  readonly live: boolean;
  readonly phone: boolean;
}) {
  const clock = useShellClock();
  const open = messagesOpenPreference.use() === 'open';
  const [read, setRead] = useState<MessagesRead>({ kind: 'loading' });
  const [showFerretry, setShowFerretry] = useState(false);
  const [nowMs, setNowMs] = useState(() => clock.now());
  const oneRequest = useRef(oneAtATime()).current;
  const reading = live && open && subject !== undefined;
  useEffect(() => {
    if (!reading || subject === undefined) return undefined;
    let stopped = false;
    let cancel: () => void = () => {};
    const refresh = async (): Promise<void> => {
      const answer = await oneRequest(
        () =>
          api.messages({
            params: { ferretId: subject },
            query: { limit: String(MESSAGES_ASKED), ...(showFerretry ? { ferretry: '1' } : {}) },
          }),
        () => stopped,
      );
      if (stopped || answer === undefined) return;
      setNowMs(clock.now());
      setRead(previous =>
        answer.ok
          ? { kind: 'ready', messages: answer.value }
          : previous.kind === 'ready'
            ? previous
            : { kind: 'failed', message: refusalSentence(answer.reason) },
      );
      cancel = clock.after(REFRESH_MS, () => void refresh());
    };
    void refresh();
    return () => {
      stopped = true;
      cancel();
    };
  }, [reading, subject, clock, oneRequest, api, showFerretry]);
  return (
    <MessageDiagram
      nowMs={nowMs}
      onFerretry={setShowFerretry}
      onToggle={next => messagesOpenPreference.write(next ? 'open' : 'closed')}
      open={open}
      phone={phone}
      read={read}
      showFerretry={showFerretry}
    />
  );
}
