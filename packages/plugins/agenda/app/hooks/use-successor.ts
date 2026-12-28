/**
 * THE NEW ITEM AN ITEM GAVE WAY TO: an item the program closed as `superseded` while it was open (a watch whose command changed) has a new
 * item about the same thing, still open; the page offers a press to it. Nothing is guessed: no such open item, no press.
 */

import type { AskRow } from '../../contract/index.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { OPEN_QUERY } from '../lib/places.ts';
import { successorOf } from '../lib/successor.ts';
import { useAskList } from './use-ask-list.ts';

export function useSuccessor(
  runtime: AgendaRuntime,
  closed:
    | (Pick<AskRow, 'id' | 'state' | 'raiser' | 'about' | 'at'> & { readonly closeReason?: string | undefined })
    | undefined,
): AskRow | undefined {
  // The open list is read only for an item that gave way to a new one: an open item's page walks nothing for this.
  const enabled = closed !== undefined && closed.state !== 'open' && closed.closeReason === 'superseded';
  const { list } = useAskList(runtime, OPEN_QUERY, { names: false, enabled });
  return successorOf(list.rows, closed);
}
