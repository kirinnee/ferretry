/**
 * The turn-one document: how it opens above the task it assigns, written ONCE for the writer (the Ferrets daemon) and for every reader
 * outside Ferrets that must tell the owner's words from Ferretry's (Conversation reads the owner's first message from it).
 */

/** How the turn-one document opens: a heading of Ferretry's, never the owner's words. */
const ASSIGNED_TASK_HEADING = '# Assigned task\n\n';

/** The turn-one document an agent reads. */
export function assignedTaskDocument(prompt: string): string {
  return `${ASSIGNED_TASK_HEADING}${prompt}\n`;
}

/** The prompt an assigned-task document was made from (the inverse of {@link assignedTaskDocument}); `undefined` for any other text. */
export function promptOfAssignedTask(document: string): string | undefined {
  if (!document.startsWith(ASSIGNED_TASK_HEADING) || !document.endsWith('\n')) return undefined;
  return document.slice(ASSIGNED_TASK_HEADING.length, document.length - 1);
}
