/**
 * A MACHINE'S CLIENT FOR A VIEW THAT MAY STAND HIDDEN behind another tab (the Topic tab beside a chat). A view that was shown stays mounted,
 * so the reader's place is kept; but while nobody sees it, what moves on the machine is not read. It is read once when it is shown again.
 */
import type { EventDef } from '@ferretry/kernel/contract';
import type { TopicClient } from './topic-runtime.ts';

/** Whether the view is on show, and who to tell when that changes. */
interface Shown {
  readonly now: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
}

export const quietClient = (client: TopicClient, shown: Shown): TopicClient => {
  const call: TopicClient['call'] = (route, init) => client.call(route, init);
  if (client.subscribe === undefined) return { call };
  const from = client as Required<TopicClient>;
  const subscribe = <Name extends string, Payload>(
    event: EventDef<Name, Payload>,
    listener: (payload: Payload) => void,
  ): (() => void) => {
    let missed: { readonly payload: Payload } | undefined;
    const offEvent = from.subscribe(event, payload => {
      if (shown.now()) listener(payload);
      else missed = { payload };
    });
    const offShown = shown.subscribe(() => {
      if (missed === undefined || !shown.now()) return;
      const { payload } = missed;
      missed = undefined;
      listener(payload);
    });
    return () => {
      offEvent();
      offShown();
    };
  };
  return { call, subscribe };
};
