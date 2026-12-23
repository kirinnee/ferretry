/**
 * WHAT A FERRET IS DOING, in one line, from the newest page of its conversation (`ferrets.doing`, offered by Ferrets' first page).
 *
 * ITS OWN WORDS FIRST. A working ferret's newest row is nearly always a tool, and "Bash" tells a person as little as "Working", so:
 *  - the ferret's last message in the page wins, however many tools came after it: its first line, trimmed of markdown marks (the
 *    card cuts it to one line);
 *  - with no message in the page, what kind of work its newest tool is, in plain words ("Running commands"); a tool with no such words
 *    says nothing, and the card keeps its own line. The command, the file and the output are never read into it.
 * THIS TURN ONLY: the walk stops at the person's last message, because what the ferret said before it ("Done.") was about the last
 * request, not this one. Never the person's own message, a slash command, a system or hook note, a notice, or a line that names a path on the machine.
 * Reading goes through the chat's own row proof and row projection, so the words are the chat's words.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { conversationEntries, readConversationRows } from '../chat/conversation-rows.ts';

/** How many of the newest rows one read asks for: enough to reach past a few tool calls to the last words (about 11 KB, measured). */
export const DOING_ROWS = 10;

/** A path on the machine: a line that has one says where, not what, so it is not a step. */
const MACHINE_PATH = /(?:^|[\s"'`(])(?:\/(?:home|Users|root|tmp|var|etc|nix|opt|usr)\/|~\/|[A-Za-z]:\\)/u;

/** The tools of the harnesses, as the work they are. Lower case; a name that is not here has no words. */
const WORK: ReadonlyMap<string, string> = new Map(
  (
    [
      ['Running commands', ['bash', 'shell', 'exec_command', 'local_shell', 'bashoutput', 'write_stdin']],
      ['Editing files', ['edit', 'multiedit', 'write', 'notebookedit', 'apply_patch', 'patch']],
      ['Reading files', ['read', 'grep', 'glob', 'ls', 'list', 'view_image']],
      ['Searching the web', ['websearch', 'webfetch', 'web_search']],
      ['Working with helpers', ['task', 'agent']],
      ['Planning its steps', ['todowrite', 'update_plan']],
    ] as const
  ).flatMap(([words, names]) => names.map(name => [name, words] as const)),
);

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
  let tools: string | undefined;
  for (let at = entries.length - 1; at >= 0; at -= 1) {
    const entry = entries[at];
    if (entry === undefined) continue;
    // A slash command (`/model`) asks for no work, so it ends no turn.
    if (entry.kind === 'user' && !entry.text.trimStart().startsWith('/')) break;
    if (entry.kind === 'assistant') {
      const said = sentenceOf(entry.text);
      if (said !== undefined) return said;
    } else if (entry.kind === 'tool' && entry.tools !== undefined && entry.tools.length > 0) {
      const last = entry.tools.at(-1);
      const name = last?.orphanResult === true ? undefined : last?.use.name;
      if (name !== undefined) tools ??= WORK.get(name.toLowerCase());
    }
  }
  return tools;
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
