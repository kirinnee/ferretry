/**
 * WHAT BOARD PROVIDES TO A CHAT'S `&F12` (`conversation.reference-proof.task`, docs/reference-standard.md §6): the proof that a
 * written id is a task THIS machine holds, whatever its project, and the task's own address.
 *
 * It is the proof Agenda's asks already use (`agenda.card-reference`): the id list is ONE read per machine
 * (`GET /v1/board/ids`), made through the half's one store, kept live by `board.changed`, and shared by every reader. Nothing is
 * read until a text on screen holds a `&F12` (`watch`), and the address is built under the daemon this hook was built for, so a
 * reference can never open another machine's board.
 *
 * A press opens the task as a tab beside the chat on screen (`here`); where there is none (a phone, a page that is no chat) it goes to the
 * task's own page, which is also what a new tab opens.
 */

import { type AppHookContext, type AppHookProviders, type ReferenceProof, showTaskHere } from '@ferretry/app';
import { CardIdSchema } from '../contract/index.ts';
import { THIS_MACHINE } from './lib/machine.ts';
import { taskPagePath } from './lib/paths.ts';
import { type BoardRuntime, boardRuntimeOf } from './views/runtime.ts';

/** The canonical id a written one names (`f12` is `F12`), or nothing for text that is not an id. */
const canonicalId = (written: string): string | undefined => {
  const parsed = CardIdSchema.safeParse(written.trim().toUpperCase());
  return parsed.success ? parsed.data : undefined;
};

export const taskProof = (
  runtime: Pick<BoardRuntime, 'store'>,
  daemon: string,
  show: typeof showTaskHere = showTaskHere,
): ReferenceProof => {
  const { store } = runtime;
  return {
    scope: 'machine',
    subscribe: store.subscribe,
    watch: () => {
      store.watchIds(THIS_MACHINE);
      // The id list is kept live for the runtime's life: there is nothing to give back.
      return () => undefined;
    },
    prove: key => {
      const id = canonicalId(key);
      return id !== undefined && store.idsState(THIS_MACHINE.daemonId).ids?.has(id) === true
        ? { key: id, state: 'open' }
        : undefined;
    },
    here: key => {
      const id = canonicalId(key);
      return id !== undefined && show({ daemon, task: id });
    },
    href: key => {
      const id = canonicalId(key);
      return id === undefined ? undefined : taskPagePath(id, daemon);
    },
  };
};

/** The half's `shell.hooks` for the reference proofs it gives Conversation, each over this half's client on that daemon. */
export const referenceProofHooks: AppHookProviders = {
  'conversation.reference-proof.task': ({ client, daemon }: AppHookContext) =>
    taskProof(boardRuntimeOf(client), daemon),
};
