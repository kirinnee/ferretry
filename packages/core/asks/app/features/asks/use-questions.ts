/**
 * THE QUESTIONS A VIEW SHOWS that are agenda objects (`contract/v2/questions.ts`), read live like {@link useAsks}: when the view opens, when Asks says an
 * ask changed, and after an answer. `of` narrows them to one ferret or one task; `undefined` reads nothing (Agenda is on and draws them).
 */
import { isStepUpRefusal } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type AgendaReplyInput,
  AsksChangedV2,
  type OpenQuestion,
  type OpenQuestions,
} from '../../../contract/v2/index.ts';
import { type AsksClient, reasonOf } from './asks-api.ts';

export type QuestionReply = AgendaReplyInput['reply'];

export type QuestionsRead =
  | { readonly status: 'loading' }
  | { readonly status: 'confirm' }
  | { readonly status: 'failed'; readonly message: string }
  | ({ readonly status: 'ready' } & OpenQuestions);

export interface QuestionsView {
  readonly read: QuestionsRead;
  readonly refresh: (loud: boolean) => void;
  /** Resolves once the answer landed; rejects with the daemon's sentence. The question is read again either way. */
  readonly answer: (question: OpenQuestion, reply: QuestionReply) => Promise<void>;
}

export type QuestionsOf = { readonly ferret: string } | { readonly task: string } | 'all' | undefined;

const LIST = 'GET /v1/questions';
const ANSWER = 'POST /v1/agendas/:id/answer';

export function useQuestions(client: AsksClient, of: QuestionsOf): QuestionsView {
  const [read, setRead] = useState<QuestionsRead>({ status: 'loading' });
  const generation = useRef(0);
  const query = of === undefined ? undefined : new URLSearchParams(of === 'all' ? {} : { ...of }).toString();

  const refresh = useCallback(
    (loud: boolean): void => {
      generation.current += 1;
      const mine = generation.current;
      if (query === undefined) return;
      client.call<OpenQuestions>(LIST, { query: Object.fromEntries(new URLSearchParams(query)), quiet: !loud }).then(
        body => {
          if (generation.current === mine) setRead({ status: 'ready', ...body });
        },
        (error: unknown) => {
          if (generation.current !== mine) return;
          setRead(isStepUpRefusal(error) ? { status: 'confirm' } : { status: 'failed', message: reasonOf(error) });
        },
      );
    },
    [client, query],
  );

  useEffect(() => {
    if (query === undefined) return;
    refresh(false);
    const off = client.subscribe(AsksChangedV2, () => refresh(false));
    return () => {
      generation.current += 1;
      off();
    };
  }, [client, query, refresh]);

  const answer = useCallback(
    async ({ read: { id, etag } }: OpenQuestion, reply: QuestionReply): Promise<void> => {
      try {
        await client.call(ANSWER, {
          params: { id },
          body: { etag, reply },
          headers: { 'x-fy-request-id': crypto.randomUUID() },
        });
      } finally {
        // A refusal is most often a question that changed under the reader: the new words are what they must see.
        refresh(false);
      }
    },
    [client, refresh],
  );

  return { read, refresh, answer };
}
