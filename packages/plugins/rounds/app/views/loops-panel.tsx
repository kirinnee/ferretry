/**
 * `ferret.side` — THE LOOPS OF THIS MACHINE, and every loop that was opened beside the chat.
 *
 * The list is the panel's own tab ("Loops"). A loop pressed in it, or a `~L4` pressed anywhere beside the chat (the host's `show-loop`), gets a
 * tab of ITS OWN named by its title, as a task does: several stay open, the X closes one, and the chat never moves. Which are open is kept
 * with the ferret's workspace. A phone has no column: a press there goes to the loop's own page.
 */
import {
  daemonOfClient,
  showLoopHere,
  usePanelIntent,
  useRead,
  useRouter,
  useScreenHref,
  useWorkspaceInstanceList,
  useWorkspaceInstances,
} from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { type AppComponent, endpointsClient, type PanelProps, type PluginClient } from '@ferretry/kernel/manifest';
import { formatLoopRef, type LoopId, LoopIdSchema } from '@ferretry/plugin-loops/contract';
import { type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { LoopsEndpoints } from '../../contract/index.ts';
import { loopState } from '../lib/loop-view.ts';
import { createLoopPage } from './loop-screen.tsx';

/** The shell's name for this panel, and so the first part of every tab it owns. */
const PANEL = 'rounds.loops';
const LIST_EVERY_MS = 30_000;

interface OpenLoop {
  readonly id: LoopId;
  /** Its title once read; until then the tab says the loop's number. */
  readonly title?: string;
}
const NONE: readonly OpenLoop[] = [];
const never = (): (() => void) => () => undefined;

export const createLoopsPanel = (client: PluginClient): AppComponent<PanelProps> => {
  const api = endpointsClient(LoopsEndpoints, client);
  const daemon = daemonOfClient(client);
  const LoopPage = createLoopPage(client);

  function LoopList({ hidden }: { readonly hidden: boolean }): ReactNode {
    const list = useRead(call => api.listLoops({ ...call }), [api], { every: hidden ? undefined : LIST_EVERY_MS });
    const { navigate } = useRouter();
    const hrefOf = useScreenHref();
    const open = (loop: LoopId): void => {
      if (daemon === undefined || showLoopHere({ daemon, loop })) return;
      const to = hrefOf(daemon, 'rounds', 'loop', { loop });
      if (to !== undefined) navigate(to);
    };
    if (list.value === undefined)
      return list.error === undefined ? (
        <p className="fy-loops__line" role="status">
          Reading…
        </p>
      ) : (
        <p className="fy-loops__line" role="alert">
          The loops could not be read.{' '}
          <Button onClick={() => void list.reload()} size="sm" type="button" variant="quiet">
            Try again
          </Button>
        </p>
      );
    const { rows, halted } = list.value;
    if (rows.length === 0) return <p className="fy-loops__line">This machine has no loops yet.</p>;
    return (
      <>
        {halted === null ? null : <p className="fy-loops__line">All loops are stopped right now.</p>}
        <ul className="fy-loops">
          {rows.map(loop => {
            const { word, tone } = loopState(loop.state);
            return (
              <li key={loop.id}>
                <button onClick={() => open(loop.id)} type="button">
                  <span className="fy-loops__title">{loop.title}</span>
                  <span className="fy-item-number">{formatLoopRef(loop.id)}</span>
                  <span className="kt-badge" data-tone={tone}>
                    {word}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </>
    );
  }

  return function LoopsPanel({ intent }: PanelProps): ReactNode {
    const workspace = useWorkspaceInstances();
    const [open, setOpen] = useState<readonly OpenLoop[]>(
      () => (workspace?.remembered.get(PANEL) as readonly OpenLoop[] | undefined) ?? NONE,
    );
    useEffect(() => {
      workspace?.remembered.set(PANEL, open);
    }, [workspace, open]);
    // Taken once: a loop closed by its X stays closed when the panel is drawn anew. The same loop asked for again is the same tab.
    usePanelIntent(intent, 'show-loop', () => {
      const id = LoopIdSchema.safeParse(intent?.target).data;
      if (id !== undefined) setOpen(now => (now.some(loop => loop.id === id) ? now : [...now, { id }]));
    });
    useWorkspaceInstanceList(
      PANEL,
      open.map(({ id, title }) => ({ id, label: title ?? formatLoopRef(id) })),
      { select: () => undefined, close: id => setOpen(now => now.filter(loop => loop.id !== id)) },
    );
    const active = useSyncExternalStore(workspace?.subscribe ?? never, workspace?.active ?? (() => ''));
    // On a phone a panel stays drawn behind the one on show; outside a shell there is nothing to be behind.
    const hidden = workspace !== null && active !== PANEL && !active.startsWith(`${PANEL}:`);
    const shown = open.find(loop => active === `${PANEL}:${loop.id}`)?.id;
    const titled = useCallback(
      (title: string): void =>
        setOpen(now =>
          now.some(loop => loop.id === shown && loop.title !== title)
            ? now.map(loop => (loop.id === shown ? { ...loop, title } : loop))
            : now,
        ),
      [shown],
    );
    return shown === undefined ? (
      <LoopList hidden={hidden} />
    ) : (
      <LoopPage hidden={hidden} key={shown} loopId={shown} onTitle={titled} />
    );
  };
};
