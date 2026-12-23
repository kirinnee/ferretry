/**
 * WHAT A FERRET IS DOING, in one line, from the newest page of its conversation (`ferrets.doing`, offered by Ferrets' first page).
 *
 * THE NEWEST ROW THAT SAYS SOMETHING. Walking back from the newest, the first of these wins:
 *  - the ferret's own words: the first line of its last message, trimmed of markdown marks (the card cuts it to one line);
 *  - a run of tools, in the words the chat's collapsed line already uses (`summarizeToolRun`: "Bash, Edit ×2"). The command, the
 *    file and the output are never read into the line.
 * Never the person's own message, a slash command, a system or hook note, a notice, or a line that names a path on the machine.
 * Reading goes through the chat's own row proof and row projection, so the words are the chat's words.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { conversationEntries, readConversationRows } from '../chat/conversation-rows.ts';
import { summarizeToolRun } from '../chat/tool-group.tsx';

/** How many of the newest rows one read asks for: the fewest that still find a line (measured, see the report). */
export const DOING_ROWS = 5;

/** A path on the machine: a line that has one says where, not what, so it is not a step. */
const MACHINE_PATH = /(?:^|[\s"'`(])(?:\/(?:home|Users|root|tmp|var|etc|nix|opt|usr)\/|~\/|[A-Za-z]:\\)/u;

/** The first line of a message that has words in it, without its markdown marks; `undefined` when it has none to say. */
export function sentenceOf(text: string): string | undefined {
  let fenced = false;
  for (const raw of text.split('\n')) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('```')) {
      fenced = !fenced;
      continue;
    }
    if (fenced || trimmed === '') continue;
    const line = trimmed
      .replace(/^(?:[#>*\-+]+\s+)+/u, '')
      .replace(/[*_`]+/gu, '')
      .trim();
    if (line === '' || MACHINE_PATH.test(line)) return undefined;
    return line;
  }
  return undefined;
}

type Rows = NonNullable<ReturnType<typeof readConversationRows>>;

/** The line the newest page says, or `undefined` when nothing in it says what the ferret does. */
export function doingOfRows(rows: Rows): string | undefined {
  const entries = conversationEntries(rows);
  for (let at = entries.length - 1; at >= 0; at -= 1) {
    const entry = entries[at];
    if (entry === undefined) continue;
    if (entry.kind === 'assistant') {
      const said = sentenceOf(entry.text);
      if (said !== undefined) return said;
    } else if (entry.kind === 'tool' && entry.tools !== undefined && entry.tools.length > 0) {
      return summarizeToolRun(entry.tools);
    }
  }
  return undefined;
}

/** One read of the newest page of `ferret`'s conversation, and the line it says. Rejects when the machine cannot be read. */
export async function readDoing(client: Pick<PluginClient, 'call'>, ferret: string): Promise<string | undefined> {
  const answer = await client.call<unknown>('GET /v1/ferrets/:ferretId/conversation-rows', {
    params: { ferretId: ferret },
    query: { max: String(DOING_ROWS) },
    quiet: true,
  });
  const rows = readConversationRows((answer as { readonly rows?: unknown } | null)?.rows);
  if (rows === undefined) throw new Error('the conversation page cannot be read');
  return doingOfRows(rows);
}
