/**
 * What an AGENT's write of `config/claude-code/hooks/<name>.yaml` is held for. A hook is a command Claude Code runs on
 * an event in every ferret whose profile names it, so a ferret that adds or changes one writes code the owner has not
 * seen (a Codex hook is held the same way, owner ruling !A525 item 9). The hold is the kernel's `heldForAgents`: asked for
 * an agent's write and for a text that reached the disk unacknowledged (a hand edit, a copied file), never for the
 * owner's own ways in (the Harness page, `fy harness claude-code hooks add`), which write on the owner's behalf and are
 * acknowledged. A removal, and a change that only takes hooks away, is never held. Pure and total.
 *
 * The sentence says WHAT WILL RUN: each new or changed command, on its event. The file's own path is on the Request the
 * owner reads. A secret never appears here: a value that looks like one is refused where the file is written.
 */
import type { HooksItem } from './wire.ts';

/** How much of one command a sentence shows before it says it was cut; the owner's file view shows the whole. */
const COMMAND_SHOWN = 120;
/** How much of the whole list a sentence shows before it counts the rest. */
const LIST_SHOWN = 240;
const DEPTH = 4;

const cut = (text: string, limit: number): string => (text.length <= limit ? text : `${text.slice(0, limit - 1)}…`);

/** Every `command` string an entry holds, nested groups included, in order. A hook of another kind says so. */
function programsOf(entry: unknown, depth = 0): readonly string[] {
  if (depth > DEPTH || typeof entry !== 'object' || entry === null) return [];
  if (Array.isArray(entry)) return entry.flatMap(item => programsOf(item, depth + 1));
  const record = entry as Readonly<Record<string, unknown>>;
  const own = typeof record.command === 'string' ? [`\`${cut(record.command, COMMAND_SHOWN)}\``] : [];
  const kind =
    own.length === 0 && typeof record.type === 'string' && record.type !== 'command'
      ? [`a "${cut(record.type, 24)}" hook`]
      : [];
  const inner = Object.entries(record)
    .filter(([key]) => key !== 'command')
    .flatMap(([, value]) => programsOf(value, depth + 1));
  return [...own, ...kind, ...inner];
}

/** The entries of `after` that `before` does not already have for the same event, as written. */
function newEntries(before: HooksItem | undefined, after: HooksItem): readonly (readonly [string, unknown])[] {
  return Object.entries(after.hooks).flatMap(([event, entries]) => {
    const had = new Set((before?.hooks[event] ?? []).map(entry => JSON.stringify(entry)));
    return entries.filter(entry => !had.has(JSON.stringify(entry))).map(entry => [event, entry] as const);
  });
}

/** The words for one held hooks edit; empty when the edit adds nothing that was not already there (a description, hooks taken away). */
export function hooksItemAgentHeld(before: HooksItem | undefined, after: HooksItem): readonly string[] {
  const added = newEntries(before, after);
  if (added.length === 0) return [];
  const lines = added.map(([event, entry]) => {
    const programs = programsOf(entry);
    return `on ${event}: ${programs.length === 0 ? 'a hook this machine cannot describe' : programs.join(' and ')}`;
  });
  let shown = '';
  let count = 0;
  for (const line of lines) {
    const next = shown === '' ? line : `${shown}; ${line}`;
    if (shown !== '' && next.length > LIST_SHOWN) break;
    shown = cut(next, LIST_SHOWN);
    count += 1;
  }
  const more = lines.length - count;
  return [
    `${before === undefined ? 'a new' : 'a changed'} Claude Code hook will run ${shown}${more > 0 ? ` and ${String(more)} more (see the file)` : ''}`,
  ];
}
