import {
  type AskId,
  type AskFull,
  type AsksApiV2,
  AskRefusedError,
  type CloseInput,
  type RaiseInput,
  type RaiseMeta,
} from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';

/** One ask as these tests read it: the card Conversation raised, by its raise key's entry. */
export interface FakeItem {
  readonly id: AskId;
  /** The entry the raise key is made from (`cody:call_1`). */
  readonly entry: string;
  readonly key: string;
  readonly full: AskFull;
  readonly state: 'open' | 'closed';
  /** `answered` when Conversation closed it because the owner answered in the chat, else `withdrawn`. */
  readonly reason: 'answered' | 'withdrawn' | undefined;
}

/**
 * The Asks v2 port as Conversation sees it: ONE machine's in-memory store (`StubAsksV2Store`, the contract's own
 * suite-tested stand-in) seen as the `conversation` plugin, with the failures a test steers (an Asks that is down, a
 * board that says no) in front of it.
 */
export function fakeAsks() {
  const store = new StubAsksV2Store();
  const view = store.view('conversation');
  const closes = new Map<string, CloseInput>();
  /** Every raise that reached the store, as it was asked (the store keeps no `fields`, so the form is read here). */
  const raises: { readonly input: RaiseInput; readonly meta: RaiseMeta }[] = [];
  const fail = { raise: 0, close: 0, attempts: 0, refuse: undefined as { message: string; code?: string } | undefined };
  let registered: Parameters<AsksApiV2['registerSource']>[0] | undefined;
  const api: Pick<AsksApiV2, 'raise' | 'find' | 'show' | 'close' | 'registerSource' | 'answers'> = {
    raise: async (input, meta) => {
      fail.attempts += 1;
      if (fail.refuse !== undefined) throw new AskRefusedError(fail.refuse.message, fail.refuse.code);
      if (fail.raise > 0) {
        fail.raise -= 1;
        throw new Error('asks is unavailable');
      }
      raises.push({ input, meta });
      return await view.raise(input, meta);
    },
    find: async query => await view.find(query),
    answers: async (scope, after) => await view.answers(scope, after),
    show: async ref => await view.show(ref),
    close: async (ref, input, meta) => {
      if (fail.close > 0) {
        fail.close -= 1;
        throw new Error('asks is unavailable');
      }
      closes.set(ref, input);
      await view.close(ref, input, meta);
    },
    registerSource: source => {
      registered = source;
      view.registerSource(source);
    },
  };
  const items = (): readonly FakeItem[] =>
    [...store.asks.values()].map(({ full }) => {
      const key = full.raiseKey ?? '';
      const input = closes.get(full.id);
      return {
        id: full.id as AskId,
        entry: key.slice(key.indexOf(':') + 1),
        key,
        full,
        state: full.state === 'open' ? 'open' : 'closed',
        reason: input === undefined ? undefined : input.note === undefined ? 'withdrawn' : 'answered',
      };
    });
  return {
    api,
    store,
    fail,
    items,
    raises,
    /** The raise input a card was made from, by its entry. */
    inputOf: (entry: string) => raises.find(each => each.meta.raiseKey?.endsWith(`:${entry}`))?.input,
    open: () => items().filter(item => item.state === 'open'),
    /** The `apply` Conversation registered, as the store runs it before an answer is marked. */
    source: () => registered,
    /** The owner answers on the Agenda (a transport speaks for them): the store runs `apply` first. */
    ownerAnswer: async (ask: AskId, answer: Parameters<AsksApiV2['answer']>[1], requestId = `req-${ask}`) =>
      await store.view('agenda').answer(ask, answer, { requestId, by: 'host' }),
  };
}
