import { ReferenceSurfaceProvider, useReferenceProofs, useReferenceSurface, useViewPlace } from '@ferretry/app';
import { type ReactNode, useMemo } from 'react';
import { useTaskReferenceProof } from '../hooks/use-board.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import type { DaemonConnection } from '../lib/machine.ts';
import { boardTaskPath } from '../lib/paths.ts';

/**
 * WHAT A TASK'S WORDS MAY LINK TO. Syntax is not proof: `&F12` in a task's text links only when that task is one this
 * machine holds (`useTaskReferenceProof`, the same proof the agenda's reference renderer uses), and a tap opens it in the
 * Board. The link is a real address, `/d/<daemon>/board/F4`, so a new tab or a middle click opens the task itself; a plain
 * click is taken after the task is proved again. Every other kind of reference keeps what the surrounding shell already proved, so the one Work prose view reads a
 * task's text as it reads the chat's.
 */
export function TaskReferences({
  store,
  connection,
  tasks,
  onNavigate,
  ferret,
  children,
}: {
  readonly store: DaemonBoardStore;
  readonly connection: DaemonConnection;
  /** The tasks the page already holds, so a reference to one of them proves at once. */
  readonly tasks?: readonly { readonly id: string }[];
  readonly onNavigate: (to: string) => void;
  /** The ferret that owns the task: with it the ferret's own skills, terminals and pages prove too, and open beside its chat. */
  readonly ferret?: string | undefined;
  readonly children: ReactNode;
}) {
  const proves = useTaskReferenceProof(store, connection, tasks);
  const outer = useReferenceSurface();
  // The machine this view is drawn for: its address is the task's destination, so a new tab opens THAT machine's task.
  const daemon = useViewPlace()?.daemon;
  // The chat's own readers once (`+project`, `^item`, `#topic`, and with a ferret `/skill`, `%terminal`, `%browser`), unless the shell already proves a kind.
  const proofs = useReferenceProofs(daemon, ferret, onNavigate);
  const surface = useMemo(
    () => ({
      ...proofs.props,
      referenceAnswers: proofs.answers,
      ...outer,
      taskReferenceResolver: proves,
      taskHref: (id: string) => boardTaskPath(undefined, id.toUpperCase(), daemon),
      onTaskOpen: (id: string) => onNavigate(boardTaskPath(undefined, id.toUpperCase(), daemon)),
    }),
    [outer, proves, proofs, onNavigate, daemon],
  );
  return <ReferenceSurfaceProvider surface={surface}>{children}</ReferenceSurfaceProvider>;
}
