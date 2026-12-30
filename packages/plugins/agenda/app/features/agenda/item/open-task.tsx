/**
 * THE WAY FROM A TASK'S DOCUMENT IN AN ITEM TO THE TASK ITSELF (owner, 28 Dec 2026: "have an icon so we know it IS embeded and we can click to open the origianl
 * in the side panel too"), at the right of its first line, as "Open topic" stands on a page of a topic. An item covers the chat, so from there the press
 * goes to the chat with the task open beside it, on this same document, and Back brings the item again; on a window with room for the side column the task
 * opens as a tab of that column and the item stays, and an item beside the chat leaves the chat where it is.
 */
import { FileText } from 'lucide-react';
import {
  Button,
  showTaskHere,
  taskBesideAddress,
  taskPageAddress,
  useOverlayOwnChat,
  useRouter,
  useSheetBesideOwnChat,
} from '../../../shell.ts';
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
  const covers = useOverlayOwnChat() !== undefined;
  // An item beside its own chat's side column leaves the item where it is: the task opens as a tab there, the way a pressed \`&F1\` does.
  const stays = useSheetBesideOwnChat(daemon, ferret);
  const open = (): void => {
    if ((!covers || stays) && showTaskHere({ daemon, task, tab })) return;
    navigate(
      ferret === undefined ? taskPageAddress(daemon, task, tab) : taskBesideAddress({ daemon, ferret, task, tab }),
    );
  };
  return (
    <Button className="fy-item__open" data-open-task={task} onClick={open} type="button" variant="quiet">
      <TaskMark /> Open task
    </Button>
  );
}
