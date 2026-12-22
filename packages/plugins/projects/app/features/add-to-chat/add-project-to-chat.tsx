import { useAppHook } from '@ferretry/app';
import {
  CONVERSATION_ADD_TO_CHAT_HOOK,
  CONVERSATION_PROVIDED_APP_HOOKS,
  type ConversationAddToChat,
} from '@ferretry/plugin-conversation/contract';
import { MessageSquarePlus } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { activeProjectFerrets, projectFerrets } from '../../lib/ferrets.ts';
import { useFerretRoster } from '../project-page/roster-store.ts';

/** Said when no Conversation can take the reference on this machine. */
export const NO_ADD_TO_CHAT = 'Adding to the chat needs Conversation on this machine.';
/** Said when the project has no ferret whose message box could take it. */
export const NO_FERRET_TO_ADD_TO = 'No ferret is working in this project, so there is no message box to add it to.';

/** The sentence for adding `reference` to `ferret`, from the hook's value (or its absence). */
export const addProjectMessage = (hook: unknown, ferret: string, reference: string): string =>
  CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_ADD_TO_CHAT_HOOK](hook)
    ? (hook as ConversationAddToChat).add(ferret, reference).message
    : NO_ADD_TO_CHAT;

/**
 * "ADD TO CHAT" FOR A PROJECT (a project's page and its row in the list): puts `+handle` in the message box of a ferret
 * working in THIS project. Conversation owns the delivery (`conversation.add-to-chat`); this only asks which ferret. One
 * working ferret is added to at once; several are listed to choose from; none says so. The roster is read when the button
 * is first pressed, never before. A project with no handle yet (an older record, made at its next read) offers nothing.
 */
export function AddProjectToChat({
  client,
  daemon,
  project,
  projects,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
  /** Every project on this machine: a ferret belongs to the one that holds its folder. */
  readonly projects: readonly ProjectInfo[];
}) {
  const hook = useAppHook(daemon, CONVERSATION_ADD_TO_CHAT_HOOK);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const read = useFerretRoster(client, open);
  const listId = useId();
  const working = useMemo(
    () => (read.ferrets === null ? null : activeProjectFerrets(projectFerrets(project, projects, read.ferrets))),
    [project, projects, read],
  );
  const handle = project.handle;
  if (handle === undefined) return null;
  const reference = `+${handle}`;
  const add = (ferret: string): void => {
    setMessage(addProjectMessage(hook, ferret, reference));
    setOpen(false);
  };
  const press = (): void => {
    const only = working?.length === 1 ? working[0] : undefined;
    if (only === undefined) setOpen(value => !value);
    else add(only.id);
  };
  return (
    <div className="fy-add-project relative" data-add-project-to-chat={project.id}>
      <button
        aria-controls={open ? listId : undefined}
        aria-expanded={open}
        className="kt-btn kt-btn--sm"
        data-variant="ghost"
        type="button"
        onClick={press}
      >
        <MessageSquarePlus size={14} aria-hidden="true" /> Add to chat
      </button>
      {open ? (
        // Under the button, over what follows it: a header or a card row never grows to hold the list.
        <ul
          className="kt-panel absolute left-0 top-full z-10 m-0 mt-xs grid min-w-full list-none gap-xs p-xs"
          id={listId}
          data-add-project-ferrets=""
        >
          {working === null ? (
            <li className="text-meta text-muted">{read.failure === null ? 'Reading the ferrets…' : read.failure}</li>
          ) : working.length === 0 ? (
            <li className="text-meta text-muted">{NO_FERRET_TO_ADD_TO}</li>
          ) : (
            working.map(ferret => (
              <li key={ferret.id}>
                <button className="kt-btn kt-btn--sm" type="button" onClick={() => add(ferret.id)}>
                  {ferret.name}
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}
      <p className={message === '' ? 'sr-only' : 'm-0 text-meta text-muted'} role="status" data-add-project-status="">
        {message}
      </p>
    </div>
  );
}
