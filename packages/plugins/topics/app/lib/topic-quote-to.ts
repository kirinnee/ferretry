/**
 * WHERE WORDS MARKED ON A TOPIC GO WHEN NO MESSAGE BOX IS IN FRONT: the chat this page was opened from (the pane in front), else the ferret the
 * topic belongs to now (its lead). Each only while the machine lists it by name: a ferret that is gone or archived has no box, and the quote is
 * then copied. The names are the fleet's own, never read out of the page; with no Conversation on the machine there is no one to quote to.
 */
import { getForegroundPinScope, type QuoteCandidate, type QuoteTo, quoteToFirst, useAppHook } from '@ferretry/app';
import { CONVERSATION_KEEP_WORDS_HOOK, CONVERSATION_PROVIDED_APP_HOOKS } from '@ferretry/plugin-conversation/contract';
import { useLeadNames } from './topic-lead-names.ts';

export function useQuoteTo(client: object, daemon: string | undefined, lead: string | undefined): QuoteTo | undefined {
  const opened = getForegroundPinScope();
  const front = daemon !== undefined && opened?.daemonId === daemon ? opened.ferretId : undefined;
  const ids = [front, lead].filter((id): id is string => id !== undefined && id !== '');
  const nameOf = useLeadNames(client, ids);
  const provided = useAppHook(daemon, CONVERSATION_KEEP_WORDS_HOOK);
  const keeper = CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_KEEP_WORDS_HOOK](provided) ? provided : undefined;
  const candidate = (id: string | undefined): QuoteCandidate | undefined =>
    id === undefined || id === '' ? undefined : { id, name: nameOf(id) };
  return quoteToFirst([candidate(front), candidate(lead)], keeper);
}
