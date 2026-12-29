/**
 * HOW A REQUEST THAT LEFT THE LIST ENDED, from the machine's own record of it (the whole ask, read by its number): the same reading an item gets with its
 * Requests (`ShownRequest`), so a list and an item never say two things. `undefined` while it is open, for example one that was only put off. PURE.
 */
import { requestSaid, type ShownRequest } from '@ferretry/core-asks/contract/v2';
import type { AskFull } from '../../contract/index.ts';

interface GivenAnswer {
  readonly effect?: string;
  readonly choice?: string;
  readonly text?: string;
}

const isGiven = (answer: unknown): answer is GivenAnswer => typeof answer === 'object' && answer !== null;

export function endedRequest(ask: AskFull): ShownRequest | undefined {
  if (ask.state === 'open') return undefined;
  return {
    id: ask.id,
    state: 'ended',
    ended: {
      said: requestSaid({
        raiser: ask.raiser ?? '',
        raiseKey: ask.raiseKey,
        closeReason: ask.closeReason,
        answer: isGiven(ask.answer) ? ask.answer : undefined,
      }),
      at: (ask.closedAt ?? '') as NonNullable<ShownRequest['ended']>['at'],
      ...(ask.answeredBy === undefined ? {} : { by: ask.answeredBy }),
    },
  };
}
