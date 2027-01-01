/**
 * TWO FACES OF ONE CLIENT. A screen's reader is a function of the client it reads through, however many routes it puts together. Handed
 * {@link fromKept} it answers with what this device keeps, or fails at the first thing it does not; handed {@link andKeep} it asks the machine,
 * and every answer is kept for the next press. So a reader is written once, and no screen builds a store of its own.
 */
import { isGrantRefusal } from '@ferretry/kernel/manifest';
import { daemonOfClient, noteClientDaemon } from '../connect/daemon-of.ts';
import { type KeptAnswers, type KeptAsk, keptOfClient } from './kept-answers.ts';

/** What a reader needs of its client. */
export interface KeptClient {
  // biome-ignore lint/suspicious/noExplicitAny: the answer is whatever the caller's own reader parses, as with the client itself
  call: (route: string, init?: any) => Promise<any>;
}

/** This device keeps nothing for a read. Only a reader over {@link fromKept} ever meets it. */
class NotKeptError extends Error {
  constructor(route: string) {
    super(`nothing is kept of ${route}`);
    this.name = 'NotKeptError';
  }
}

/** For a reader that turns every failure into an answer: this one is no answer of the machine, so it goes on. */
export const isNotKept = (failure: unknown): boolean => failure instanceof NotKeptError;

/** The machine's word that this device has no business with the answer any more, or that the thing is gone. */
export const isOver = (failure: unknown): boolean => {
  const status = (failure as { readonly status?: unknown } | null)?.status;
  return isGrantRefusal(failure) || status === 404 || status === 410;
};

/** `client` with another way to read; what a reader does not use (`subscribe`, `socket`) stays the client's own. */
const over = <Client extends KeptClient>(client: Client, call: KeptClient['call']): Client => {
  // `conditional` would go round the kept answer: a held read over this client falls back to `call` (`held-reads.ts`).
  const face = { ...client, call, conditional: undefined, heldStore: undefined, keeps: undefined };
  const daemon = daemonOfClient(client);
  if (daemon !== undefined) noteClientDaemon(face, daemon);
  return face;
};

interface Faces {
  readonly kept: KeptClient;
  readonly keeping: KeptClient;
}
const faces = new WeakMap<object, Faces>();

const facesOf = (client: KeptClient, kept: KeptAnswers): Faces => {
  const made = faces.get(client);
  if (made !== undefined) return made;
  const both: Faces = {
    kept: over(client, async (route: string, init: KeptAsk = {}) => {
      const held = await kept.read(route, init);
      if (held === undefined) throw new NotKeptError(route);
      return held.body;
    }),
    keeping: over(client, async (route: string, init?: KeptAsk) => {
      const stamp = kept.stamp(route, init ?? {});
      try {
        const body: unknown = await (init === undefined ? client.call(route) : client.call(route, init));
        void kept.keep(route, init ?? {}, body, stamp);
        return body;
      } catch (failure) {
        if (isOver(failure)) void kept.drop(route, init ?? {});
        throw failure;
      }
    }),
  };
  faces.set(client, both);
  return both;
};

/** `client` answering only from what this device keeps; `undefined` for a client the shell did not make (it keeps nothing). */
export const fromKept = <Client extends KeptClient>(client: Client): Client | undefined => {
  const kept = keptOfClient(client);
  return kept === undefined ? undefined : (facesOf(client, kept).kept as Client);
};

/** `client`, with every answer kept for the next press. */
export const andKeep = <Client extends KeptClient>(client: Client): Client => {
  const kept = keptOfClient(client);
  return kept === undefined ? client : (facesOf(client, kept).keeping as Client);
};

/** `PATCH /v1/x/:id` is about what `GET /v1/x/:id` answers. */
const readOf = (route: string): string | undefined =>
  /^(?:GET|HEAD) /u.test(route) ? undefined : route.replace(/^[A-Z]+ /u, 'GET ');

/**
 * A press that changed something makes the kept answer of the same address old: the screen opened next would show for a moment what was there
 * before the press. So that one answer goes, whatever became of the press, and a read that was under way beside it is not kept.
 */
export const dropAfterWrites = <Client extends KeptClient>(client: Client, kept: KeptAnswers): Client => {
  const noting =
    (send: KeptClient['call']): KeptClient['call'] =>
    async (route, init) => {
      const read = readOf(route);
      try {
        return await send(route, init);
      } finally {
        if (read !== undefined) void kept.wrote(read, init?.params === undefined ? {} : { params: init.params });
      }
    };
  const { callWithStatus } = client as { readonly callWithStatus?: KeptClient['call'] };
  return {
    ...client,
    call: noting(client.call),
    ...(callWithStatus === undefined ? {} : { callWithStatus: noting(callWithStatus) }),
  };
};

/**
 * THE KEPT ANSWER FIRST, THEN THE MACHINE'S, for a reader that has its own effect. `show` hears what this device keeps, if it keeps all of it
 * and the machine has not answered yet; the promise is the machine's own answer, or its failure, as if nothing had been kept.
 *
 * `ahead` (`useAhead`): the part is only being made ready, so what this device keeps is the answer, and the machine is asked for nothing it has
 * already said. Nothing is shown before its answer then, so a reader that only asks this way has no `show`.
 */
export async function keptFirst<Client extends KeptClient, Value>(
  client: Client,
  read: (from: Client) => Promise<Value>,
  show: ((value: Value) => void) | undefined,
  { ahead = false }: { readonly ahead?: boolean } = {},
): Promise<Value> {
  let answered = false;
  const kept = fromKept(client);
  if (ahead && kept !== undefined) {
    try {
      return await read(kept);
    } catch {
      // Not all of it is kept: it is asked for now, while nobody waits.
    }
  } else if (kept !== undefined)
    void read(kept).then(
      value => {
        if (!answered) show?.(value);
      },
      () => undefined,
    );
  const value = await read(andKeep(client));
  answered = true;
  return value;
}
