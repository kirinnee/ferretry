/**
 * A FIRST MESSAGE THAT NEVER WENT OUT: its ferret was stopped before it was typed, could not start, or was started again without it. The words
 * would stand nowhere, so they stand here, as the words left on a deleted ferret's page do: to read, to copy, to send with ONE button, or to throw
 * away. The machine says whether there is such a message and reads its words (what it masks stays masked, here and in the copy); it sends what it
 * kept itself, once, whoever presses and however often. One whose sending began and was never proved is shown without that button.
 */
import { ActionButton, browserClipboardWriter, Button, type ClipboardWriter, CopyButton } from '@ferretry/app/ui';
import type { HandoffDocument } from '@ferretry/core-mailbox/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { daemonConnection } from '../composer/seam.ts';
import { readHandoff } from './chat-reads.ts';
import { HandoffFiles } from './handoff-message.tsx';

const FIRST_TURN = 'turn-1';
const THROW = 'Throw away…';
const KEEP = 'Keep it';
const AnswerSchema = z.object({
  messageNotSent: z.literal(true).optional(),
  messageUnsure: z.literal(true).optional(),
  filesLost: z.literal(true).optional(),
});

interface Unsent {
  readonly ferret: string;
  readonly message: HandoffDocument;
  /** Whether it certainly did not go out: only then it may be sent. */
  readonly sure: boolean;
  readonly filesLost: boolean;
}

/** An older machine, a refusal or an error is a no: nothing is claimed on a guess. */
const readUnsent = async (client: Pick<PluginClient, 'call'>, ferret: string): Promise<Unsent | undefined> => {
  const read = AnswerSchema.safeParse(
    await client.call('GET /v1/ferrets/:ferretId/start-wait', { params: { ferretId: ferret } }),
  );
  if (!read.success || (read.data.messageNotSent ?? read.data.messageUnsure) === undefined) return undefined;
  return {
    ferret,
    message: await readHandoff(client, ferret, FIRST_TURN),
    sure: read.data.messageNotSent === true,
    filesLost: read.data.filesLost === true,
  };
};

export function NotSentNotice({
  client,
  daemon,
  ferret,
  moves,
  helper = false,
  canControl,
  write = browserClipboardWriter(),
}: {
  readonly client: Pick<PluginClient, 'call'>;
  readonly daemon: string;
  readonly ferret: string;
  /** Changes whenever the ferret does: the machine is asked again then, so words another device sent go from this page too. */
  readonly moves: string;
  /** A ferret started it, so its first message is not the reader's. */
  readonly helper?: boolean;
  /** Whether this connection may start and send at all. */
  readonly canControl: boolean;
  readonly write?: ClipboardWriter;
}) {
  const [held, setHeld] = useState<Unsent>();
  const [throwing, setThrowing] = useState(false);
  const look = useCallback(async () => await readUnsent(client, ferret).catch(() => undefined), [client, ferret]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `moves` is not read, it is what asks again
  useEffect(() => {
    let here = true;
    void look().then(found => {
      if (here) setHeld(found);
    });
    return () => {
      here = false;
    };
  }, [look, moves]);
  if (held?.ferret !== ferret) return null;
  // Whatever it answered, the machine is asked where the message stands now; a refusal is still said beside the button.
  const act = async (route: string, body?: object): Promise<void> => {
    try {
      await client.call(route, { params: { ferretId: ferret }, ...(body === undefined ? {} : { body }) });
      setHeld(undefined);
    } catch (error) {
      setHeld(await look());
      throw error;
    }
  };
  const whose = helper ? 'Its first message' : 'Your message';
  return (
    <section
      aria-label="Not sent"
      className="flex min-w-0 flex-col px-3 py-1 text-ui text-fg"
      data-not-sent={held.sure ? 'sure' : 'unsure'}
    >
      <div className="flex min-w-0 items-start gap-sm">
        <div className="min-w-0 flex-1">
          <p className="m-0 text-meta text-muted" role="status">
            {held.sure ? `${whose} was not sent.` : `${whose} may not have arrived. Look in the chat.`}
            {held.filesLost ? ' Its files are gone.' : ''}
          </p>
          {/* The foot fades, so a long message shows that it goes on; the room beneath the last line keeps a short one whole. */}
          <div
            className="max-h-[30vh] select-text overflow-y-auto whitespace-pre-wrap break-words pb-5 pt-1.5 [mask-image:linear-gradient(to_bottom,var(--fg)_calc(100%_-_20px),transparent)]"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolled text must be reachable with the keyboard
            tabIndex={0}
          >
            {held.message.message}
            <HandoffFiles
              attachments={held.message.attachments}
              source={{ daemon: daemonConnection(daemon), sessionId: ferret }}
            />
          </div>
        </div>
        <CopyButton label="Copy the message" text={held.message.message} touch write={write} />
      </div>
      {canControl ? (
        <div className="flex flex-wrap items-center gap-2">
          {held.sure ? (
            <ActionButton
              busyLabel="Sending…"
              onAction={async () => await act('POST /v1/ferrets/:ferretId/resume', { firstMessage: true })}
            >
              Send it now
            </ActionButton>
          ) : null}
          {/* ONE button in one place, as wide in both its words: a double tap opens the question and closes it again, and never throws away. */}
          <Button onClick={() => setThrowing(!throwing)} variant="quiet">
            <span className="kt-btn__label" data-ghost={throwing ? THROW : KEEP}>
              {throwing ? KEEP : THROW}
            </span>
          </Button>
          {throwing ? (
            <ActionButton
              onAction={async () => await act('DELETE /v1/ferrets/:ferretId/first-message')}
              variant="destructive-quiet"
            >
              Throw it away
            </ActionButton>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
