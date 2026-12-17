import { ReferenceSurfaceProvider, useReferenceSurface } from '@ferretry/app';
import { type ReactNode, useMemo } from 'react';
import { useTaskReferenceProof } from '../hooks/use-board.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import type { DaemonConnection } from '../lib/machine.ts';
import { boardTaskPath } from '../lib/paths.ts';

/**
 * WHAT A TASK'S WORDS MAY LINK TO. Syntax is not proof: `&F12` in a task's text links only when that task is one this
 * machine holds (`useTaskReferenceProof`, the same proof the agenda's reference renderer uses), and a tap opens it in the
 * Board. Every other kind of reference keeps what the surrounding shell already proved, so the one Work prose view reads a
 * task's text as it reads the chat's.
 */
export function TaskReferences({
  store,
  connection,
  tasks,
  onNavigate,
  children,
}: {
  readonly store: DaemonBoardStore;
  readonly connection: DaemonConnection;
  /** The tasks the page already holds, so a reference to one of them proves at once. */
  readonly tasks?: readonly { readonly id: string }[];
  readonly onNavigate: (to: string) => void;
  readonly children: ReactNode;
}) {
  const proves = useTaskReferenceProof(store, connection, tasks);
  const outer = useReferenceSurface();
  const surface = useMemo(
    () => ({
      ...outer,
      taskReferenceResolver: proves,
      onTaskOpen: (id: string) => onNavigate(boardTaskPath(undefined, id.toUpperCase())),
    }),
    [outer, proves, onNavigate],
  );
  return <ReferenceSurfaceProvider surface={surface}>{children}</ReferenceSurfaceProvider>;
}
