/**
 * `ferret.side` — THE TASKS OF THE FERRET THE PANEL SITS BESIDE, and every task that was opened beside its chat.
 *
 * The list is the panel's own tab ("Tasks"). A task pressed in it, in the chat, in a topic or in an item laid over the chat arrives as the
 * host's `show-task` intent and gets a tab of ITS OWN beside the others, named by its title, as a file does: several stay open, the X closes
 * one, and the chat never moves. Which are open is kept with the ferret's workspace, so a window made narrow and wide again has them still.
 * A phone has no column: a press there goes to the task's own page (`navigateTo`).
 */

import { usePanelIntent, useVisitState, useWorkspaceInstanceList, useWorkspaceInstances } from '@ferretry/app';
import { useNow } from '@ferretry/app/ui';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { formatTaskRef } from '../../contract/index.ts';
import { useChatTask } from '../hooks/use-chat-task.ts';
import { useKeptPlace } from '../hooks/use-kept-place.ts';
import { readChatTasksUrl } from '../lib/board-chat-url.ts';
import { ferretNamer } from '../lib/board-present.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import { navigateTo } from '../lib/navigate.ts';
import { ChatTasks } from './chat-tasks.tsx';
import { BoardDetail } from './detail/board-detail.tsx';
import type { BoardRuntime } from './runtime.ts';
import { MACHINE, useCallsigns, useFerrets, useProjectNames } from './surface-hooks.ts';

/** The shell's name for this panel, and so the first part of every tab it owns. */
const PANEL = 'board.cards-of-ferret';

interface OpenTask {
  readonly id: string;
  /** Its title once read; until then the tab says the task's number. */
  readonly title?: string;
  /** The tab of it the last press asked for (`F12/spec`). */
  readonly openOn?: { readonly tab: string };
}

const NONE: readonly OpenTask[] = [];
const never = (): (() => void) => () => undefined;

export const createFerretTasks = (runtime: BoardRuntime): AppComponent<PanelProps> =>
  function FerretTasks({ subject, intent }: PanelProps): ReactNode {
    const ferret = subject ?? '';
    const rows = useFerrets(runtime);
    const callsigns = useCallsigns(rows);
    const names = useMemo(() => ferretNamer(callsigns), [callsigns]);
    const projectName = useProjectNames(runtime);
    const now = useNow();
    // How the reader arranged the list is there again on Back from a task's own page.
    const asked = (): string => globalThis.location?.search ?? '';
    const [agents, setAgents] = useVisitState(`tasks-private:${ferret}`, () => readChatTasksUrl(asked()).agents);
    const [expanded, setExpanded] = useVisitState(`tasks-wide:${ferret}`, () => readChatTasksUrl(asked()).expanded);
    const chat = useChatTask({
      store: runtime.store,
      connection: THIS_MACHINE,
      machineName: MACHINE.name,
      ferret,
      focus: null,
      ferrets: rows,
      agents,
    });

    const workspace = useWorkspaceInstances();
    const [open, setOpen] = useState<readonly OpenTask[]>(
      () => (workspace?.remembered.get(PANEL) as readonly OpenTask[] | undefined) ?? NONE,
    );
    useEffect(() => {
      workspace?.remembered.set(PANEL, open);
    }, [workspace, open]);
    // Taken once: a task closed by its X stays closed when the panel is drawn anew. The same task asked for again is the same tab.
    usePanelIntent(intent, 'show-task', () => {
      // `F12/spec`: the task, and the tab of it that is wanted.
      const [id = '', tab] = intent?.target?.split('/') ?? [];
      const asked = tab === undefined ? {} : { openOn: { tab } };
      if (id !== '')
        setOpen(current =>
          current.some(task => task.id === id)
            ? current.map(task => (task.id === id ? { ...task, ...asked } : task))
            : [...current, { id, ...asked }],
        );
    });
    useWorkspaceInstanceList(
      PANEL,
      open.map(({ id, title }) => ({ id, label: title ?? formatTaskRef({ id }) })),
      { select: () => undefined, close: id => setOpen(current => current.filter(task => task.id !== id)) },
    );
    const active = useSyncExternalStore(workspace?.subscribe ?? never, workspace?.active ?? (() => ''));
    const shown = open.find(task => active === `${PANEL}:${task.id}`);
    const list = useRef<HTMLDivElement>(null);
    useKeptPlace(list, active === PANEL);
    const told = useCallback(
      (id: string, title: string): void =>
        setOpen(current =>
          current.some(task => task.id === id && task.title !== title)
            ? current.map(task => (task.id === id ? { ...task, title } : task))
            : current,
        ),
      [],
    );
    const opened = useCallback((): void => setOpen(current => current.map(({ openOn: _taken, ...task }) => task)), []);
    return (
      <>
        {/* The list stays drawn behind a task, so it is where it was when the reader comes back to it. */}
        <div
          className="contents"
          hidden={shown !== undefined}
          ref={list}
          style={shown === undefined ? undefined : { display: 'none' }}
        >
          <ChatTasks
            callsigns={callsigns}
            chat={chat}
            expanded={expanded}
            now={now}
            onAgents={setAgents}
            onExpand={() => setExpanded(!expanded)}
            scope={{ daemonId: THIS_MACHINE.daemonId, ferret }}
          />
        </div>
        {shown === undefined ? null : (
          <BoardDetail
            key={shown.id}
            machine={MACHINE}
            names={names}
            now={now}
            onClose={() => undefined}
            onNavigate={navigateTo}
            onTitle={title => told(shown.id, title)}
            onOpenedOn={opened}
            openOn={shown.openOn}
            projectName={projectName}
            store={runtime.store}
            tab
            taskId={shown.id}
          />
        )}
      </>
    );
  };
