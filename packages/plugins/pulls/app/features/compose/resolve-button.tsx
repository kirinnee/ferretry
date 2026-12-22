import { Button } from '@ferretry/app/ui';
import { useRef, useState } from 'react';
import type { ReviewThread } from '../../../contract/index.ts';
import { pullParams, pullsApi } from '../../lib/client.ts';
import { failureOf, isAccountChanged } from './api.ts';
import { useMaybeCompose } from './context.tsx';
import { mintRequestId } from './use-post.ts';

/**
 * Resolves a review thread, or opens it again, as the connected account. One tap is one request id, so a double tap or a
 * retry after a lost answer changes the thread once; the page reads the threads again afterwards, so what it shows is
 * what GitHub says. Nothing is drawn outside a PR page, or while the account this posts as is not known.
 */
export function ResolveButton({ thread }: { readonly thread: ReviewThread }) {
  const compose = useMaybeCompose();
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const [working, setWorking] = useState(false);
  const busy = useRef(false);
  const held = useRef<{ readonly key: string; readonly id: string } | undefined>(undefined);
  if (compose === undefined || compose.poster === undefined || compose.poster === null) return null;
  const { client, address, poster, recheckPoster, reloadThreads, changed } = compose;
  const resolved = !thread.resolved;

  const tap = async (): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setFailure(undefined);
    // What this tap asks for names its id: asking for the opposite later is a new act.
    const key = JSON.stringify([thread.id, resolved, poster.id]);
    if (held.current?.key !== key) held.current = { key, id: mintRequestId() };
    try {
      await pullsApi(client).resolve({
        params: pullParams(address),
        body: { threadId: thread.id, resolved, account: poster },
        headers: { 'x-fy-request-id': held.current.id },
      });
      held.current = undefined;
      // Either way (done, or "not sure"), the threads are read again: what they say is the answer.
      reloadThreads();
      changed();
    } catch (cause) {
      const problem = failureOf(cause);
      if (isAccountChanged(problem)) recheckPoster();
      if (problem.carrier) reloadThreads();
      setFailure(
        problem.message === 'The comment could not be posted.' ? 'The thread could not be changed.' : problem.message,
      );
    } finally {
      busy.current = false;
      setWorking(false);
    }
  };

  return (
    <>
      <Button busy={working} data-thread-resolve={thread.id} onClick={() => void tap()} size="sm" type="button">
        {thread.resolved ? 'Reopen' : 'Resolve'}
      </Button>
      {failure !== undefined && (
        <span className="text-meta text-err" data-thread-resolve-failed={thread.id} role="alert">
          {failure}
        </span>
      )}
    </>
  );
}
