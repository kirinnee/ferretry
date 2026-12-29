/**
 * "May write in" in a ferret's details (slot `ferrets.info-row`): the projects a person let it write in for this chat, each with Take back. It says
 * nothing while there are none.
 */
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { nameOf, readChatYeses, type ShownYes, takeBackYes } from '../lib/chat-yeses.ts';
import type { ClaudeCodeClient } from '../lib/client.ts';

/** What Take back does and does not do, said once it was pressed. */
export const TAKEN_BACK = 'Taken back. It asks again from the next command on; what runs now goes on.';

export function ChatYesesRow({ client, ferret }: { readonly client: ClaudeCodeClient; readonly ferret: string }) {
  const [yeses, setYeses] = useState<readonly ShownYes[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const live = useRef(true);
  const read = useCallback(async (): Promise<void> => {
    const found = await readChatYeses(client, ferret);
    if (live.current) setYeses(found);
  }, [client, ferret]);
  useEffect(() => {
    live.current = true;
    void read();
    const stop = client.subscribe(FerretsChanged, payload => {
      if (payload.ferret === ferret) void read();
    });
    return () => {
      live.current = false;
      stop();
    };
  }, [client, ferret, read]);
  const takeBack = async (id: string): Promise<void> => {
    setBusy(id);
    setNote(null);
    try {
      await takeBackYes(client, ferret, id);
      if (live.current) setNote(TAKEN_BACK);
    } catch (cause) {
      if (live.current) setNote(cause instanceof Error ? cause.message : 'It could not be taken back.');
    }
    await read();
    if (live.current) setBusy(null);
  };
  if (yeses.length === 0 && note === null) return null;
  return (
    <div className="fy-info-row" data-info-row="May write in">
      <dt className="fy-info-row__label">
        <span>May write in</span>
      </dt>
      <dd className="fy-info-row__value">
        <span className="fy-info-row__text">
          {yeses.map(({ id, folder }) => (
            <span data-chat-yes={id} key={id} title={folder}>
              {nameOf(folder)}, for this chat{' '}
              <button
                aria-label={`Take back: writing in ${nameOf(folder)}`}
                className="fy-info-inline-action"
                disabled={busy !== null}
                onClick={() => void takeBack(id)}
                type="button"
              >
                Take back
              </button>
            </span>
          ))}
          {note === null ? null : (
            <span data-chat-yes-note="" role="status">
              {note}
            </span>
          )}
        </span>
      </dd>
    </div>
  );
}

export const createPanel = (client: ClaudeCodeClient): AppComponent<PanelProps> =>
  function ChatYesesPanel({ subject }: PanelProps) {
    return subject === undefined ? null : <ChatYesesRow client={client} ferret={subject} key={subject} />;
  };
