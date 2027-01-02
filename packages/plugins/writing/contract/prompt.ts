import { z } from 'zod';

/** The most the prompt may hold: it rides into every launch, so it is small. */
export const MAX_WRITING_PROMPT_CHARS = 16_000;

/**
 * The prompt a machine with no `writing.yaml` (or one that leaves `prompt` out) writes by: the site style the owner
 * settled on. It is the whole default; the owner replaces it in `writing.yaml`, Settings › Writing or `fy writing set`.
 */
export const DEFAULT_WRITING_PROMPT = `Write for a reader who skims. Everything you write for the owner follows this: task titles and specs, agenda asks, topic pages, and any title.

Format: Durian Markdown (Markdown, drawn by the Durian engine). Use its headings, lists, tables and code fences. Add no HTML.

Titles:
- 2 to 6 words.
- Name the thing and its state, so a list of titles reads as a status report.
- No ticket words, no "Re:", no trailing full stop.

Body:
- The answer comes first. Background after.
- One idea per line. Short lines.
- Plain words. Say "use", not "utilise".
- A list for steps or options, a table for a comparison, a sentence for the rest.
- Say what you need from the owner once, in one place, and say what you recommend.

Leave out:
- Greetings, hedging and "as you know".
- What you tried, unless it changes the answer.
- The same fact twice.
- Anything the reader can open instead (a link beats a paste).

A task's template sets its sections; this prompt sets how they read. Add no style of your own.`;

/** `writing.yaml` as written: one optional `prompt`, an unknown key refused. */
export const WritingFileSchema = z.strictObject({ prompt: z.string().max(MAX_WRITING_PROMPT_CHARS) }).partial();
export type WritingFile = z.infer<typeof WritingFileSchema>;

/**
 * The prompt a parsed `writing.yaml` means. A missing or blank `prompt` means the default, so clearing the key is how
 * the owner goes back to it, and a ferret is never launched with no writing guidance by accident.
 */
export function writingPromptFromFile(file: WritingFile | undefined): string {
  const text = file?.prompt;
  return text === undefined || text.trim() === '' ? DEFAULT_WRITING_PROMPT : text;
}

/** Whether the prompt in effect is the built-in one (no `writing.yaml`, or it leaves `prompt` blank). */
export function isDefaultWritingPrompt(file: WritingFile | undefined): boolean {
  return file?.prompt === undefined || file.prompt.trim() === '';
}

/**
 * What a launch tells a ferret about the prompt: the words, that a change reaches it as a message, and where the live
 * copy is.
 */
export function writingInstruction(prompt: string, binaryName: string): string {
  return [
    `Writing prompt (the owner's own; follow it for every task title and spec, agenda ask, topic page and title you write; when it changes you are told, and \`${binaryName} writing\` prints the current one; read it before your next write then):`,
    '',
    prompt,
  ].join('\n');
}

/**
 * What a running ferret is sent when the prompt in effect changes: ONE paragraph that names where the new prompt is.
 * It carries no prompt text on purpose. It opens with "Ferretry changed", which Conversation's owner-words reader
 * already knows for Ferretry's own notice, so a machine-wide style change is never kept as something the owner said
 * to every ferret (Board reads those words as proof of who asked for a task); a message with the prompt under it would
 * put the prompt's own paragraphs among them. It is sent as a note under the ferret's next message, so the Mailbox knows it word for
 * word (part Writing, `carried-note.ts`); a row compares the two, and `fy` is the name in both.
 */
export function writingChangedMessage(binaryName: string): string {
  return `Ferretry changed the writing prompt the owner set. Before your next task title or spec, agenda ask, topic page or title, run \`${binaryName} writing\` and follow what it prints in place of the prompt you were given. No reply is needed; carry on with your work.`;
}
