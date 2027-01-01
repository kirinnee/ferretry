/**
 * THE LAST ANSWER AT THE PRESS, THE NEW ONE BEHIND IT. {@link useRead} with a memory: a screen that was open before shows what it last read
 * in the turn it is opened, asks the machine again, and changes only where the answer differs. Same rules, same shape; one difference in how
 * it is called: the reader is a function of the client it reads through, because it is run over what is kept first (`kept-client.ts`).
 *
 * ```ts
 * const lessons = useKeptRead(client, (from, call) => endpointsClient(LessonsEndpoints, from).list(call), []);
 * ```
 *
 * WHAT IT IS NOT FOR: whether a person may do a thing, and a yes. Those are asked for at the press; the rule refuses their routes
 * (`kept-rule.ts`). A press that changes something sends what the person chose, and the machine judges it by what is true then.
 */
import { type DependencyList, useMemo } from 'react';
import { type Read, type ReadCall, useRead } from '../hooks/use-read.ts';
import { andKeep, fromKept, isOver, type KeptClient } from './kept-client.ts';
import { useAhead } from './read-ahead.tsx';
import { sameAnswer } from './same-answer.ts';

export function useKeptRead<Client extends KeptClient, Value>(
  client: Client,
  read: (from: Client, call: ReadCall) => Promise<Value>,
  deps: DependencyList,
  options: Omit<NonNullable<Parameters<typeof useRead<Value>>[2]>, 'first'> = {},
): Read<Value> {
  const [kept, keeping] = useMemo(() => [fromKept(client), andKeep(client)] as const, [client]);
  const ahead = useAhead();
  return useRead(call => read(keeping, call), [client, ...deps], {
    ...options,
    ...(kept === undefined
      ? {}
      : {
          first: { kept: () => read(kept, { signal: NEVER_ENDS, quiet: true }), same: sameAnswer, over: isOver, ahead },
        }),
  });
}

/** A read of what is kept is over in a moment; nothing ends it early. */
const NEVER_ENDS = new AbortController().signal;
