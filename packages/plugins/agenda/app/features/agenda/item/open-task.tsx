/**
 * THE WAY FROM A TASK'S DOCUMENT IN AN ITEM TO THE TASK ITSELF (owner, 28 Dec 2026: "have an icon so we know it IS embeded and we can click to open the origianl
 * in the side panel too"): an icon at the right of its first line, beside "Full screen". The task opens as a tab of the side column, on this
 * same document, and the item stays, as with a `&F1` pressed in its text. Where there is no such column (a phone, a narrow window, a page that is no chat) the press goes
 * to the chat with the task open, and Back brings the item again.
 */
import { FileText } from 'lucide-react';
import { Button, showTaskHere, taskBesideAddress, taskPageAddress, useRouter } from '../../../shell.ts';
import './open-task.css';

/** The mark of a document of a task, in its tab and here. */
export const TaskMark = () => <FileText aria-hidden="true" className="shrink-0" data-task-mark="" size={14} />;

export function OpenTask({
  daemon,
  task,
  tab,
  ferret,
}: {
  readonly daemon: string;
  readonly task: string;
  /** The tab of the task that holds this document. */
  readonly tab: string | undefined;
  /** Whose item it is: its chat is where the task opens beside. */
  readonly ferret: string | undefined;
}) {
  const { navigate } = useRouter();
  const open = (): void => {
    if (showTaskHere({ daemon, task, tab })) return;
    navigate(
      ferret === undefined ? taskPageAddress(daemon, task, tab) : taskBesideAddress({ daemon, ferret, task, tab }),
    );
  };
  return (
    <Button
      aria-label="Open task"
      className="fy-item__open"
      data-open-task={task}
      onClick={open}
      title="Open task"
      type="button"
      variant="quiet"
    >
      <TaskMark />
    </Button>
  );
}
