/**
 * THE ASKS A VIEW SHOWS, read live: one load function (a ferret's board, or every ferret's), read when the view opens,
 * again whenever Asks says an ask changed (`AsksChangedV2`), and again after each answer. Holds nothing of its own beyond the
 * last read.
 */
import { isStepUpRefusal } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AsksChangedV2 } from '../../../contract/v2/index.ts';
import type { ReadParts } from './ask-parts.tsx';
import { type AllBoards, type AsksClient, answerAsk, readAskParts, reasonOf } from './asks-api.ts';
import { type WaitingAsk, answerBody } from './asks-model.ts';
import type { AgendaResponse } from '../../../contract/index.ts';

type AsksRead =
  | { readonly status: 'loading' }
  /** The daemon wants the passkey step-up for the read, and the owner has not (yet) confirmed. */
  | { readonly status: 'confirm' }
  | { readonly status: 'failed'; readonly message: string }
  | ({ readonly status: 'ready' } & AllBoards);

export interface AsksView {
  readonly read: AsksRead;
  /** Read again; `loud` is a press the owner made, so the passkey is asked for if the daemon wants it. */
  readonly refresh: (loud: boolean) => void;
  /** Send one answer (no response: the bare Done of a task that asks nothing); resolves once it landed and the list is re-read, rejects with the daemon's sentence. */
  readonly answer: (ask: WaitingAsk, response: AgendaResponse | undefined) => Promise<void>;
  /** The parts of a question that the program asked for a ferret: what a yes lets through. */
  readonly parts: ReadParts;
}

export function useAsks(client: AsksClient, load: (quiet: boolean) => Promise<AllBoards>): AsksView {
  const [read, setRead] = useState<AsksRead>({ status: 'loading' });
  const generation = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  const refresh = useCallback((loud: boolean): void => {
    generation.current += 1;
    const mine = generation.current;
    loadRef.current(!loud).then(
      boards => {
        if (generation.current === mine) setRead({ status: 'ready', ...boards });
      },
      (error: unknown) => {
        if (generation.current !== mine) return;
        setRead(isStepUpRefusal(error) ? { status: 'confirm' } : { status: 'failed', message: reasonOf(error) });
      },
    );
  }, []);

  useEffect(() => {
    refresh(false);
    return client.subscribe(AsksChangedV2, () => refresh(false));
  }, [client, refresh]);

  const answer = useCallback(
    async (ask: WaitingAsk, response: AgendaResponse | undefined): Promise<void> => {
      await answerAsk(client, ask.ferret.id, answerBody(ask.item, response));
      refresh(false);
    },
    [client, refresh],
  );

  const parts = useCallback<ReadParts>(async ask => await readAskParts(client, ask), [client]);

  return { read, refresh, answer, parts };
}
