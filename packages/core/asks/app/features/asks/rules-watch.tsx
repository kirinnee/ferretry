/**
 * Draws nothing. It stands with the chat, so rules that cannot be read are not missed while the Rules tab is shut: that tab then stands among the
 * ferret's tabs with the mark of an error, and says what is wrong and what to do when it is opened.
 */
import { useFerretWorkspace, useWorkspaceTabMark } from '@ferretry/app';
import type { RulesClient } from './rules-api.ts';
import { useRules } from './use-rules.ts';

export function RulesWatch({ client, ferret }: { readonly client: RulesClient; readonly ferret: string }) {
  const { read } = useRules(client, ferret);
  const offered = useFerretWorkspace()?.shows('rules') ?? false;
  const wrong = typeof read !== 'string' && (read.damaged !== undefined || read.unreadable > 0);
  useWorkspaceTabMark('asks.rules', 'Rules', wrong && offered ? 'error' : undefined);
  return null;
}
