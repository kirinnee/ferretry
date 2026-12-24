/**
 * "Move to another machine…" IN THE FERRET'S ACTIONS MENU (`ferrets.actions-row`). Relocate owns the move, so the row is
 * Relocate's. The panel draws nothing of its own: it offers the row only while this connection may change the ferret AND
 * the source is reachable. With no available target it opens recovery only, so an interrupted export can still be released.
 */
import {
  daemonOfClient,
  useAskBeforeLeaving,
  useEveryDaemon,
  useOptionalRouter,
  useScreenHref,
  type DaemonReach,
} from '@ferretry/app';
import { Floating } from '@ferretry/app/ui';
import { type ActionsRowOffer, isActionsRowSlotProps } from '@ferretry/core-ferrets/contract';
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { MoveMachine } from '../features/move-machine.tsx';
import { MovedMark } from '../features/moved-mark.tsx';
import type { MovedStore } from '../lib/moved-store.ts';

const MOVE_MACHINE_ROW_ID = 'move-machine';
const OPEN_MOVED_ROW_ID = 'open-moved';

const MOVE_LABEL = 'Move to another machine…';
const RECOVERY_LABEL = 'Check for an interrupted move…';

/** With no other machine to move to, the row only opens the recovery check, so it says so. */
const rowOf = (run: () => void, hasTarget: boolean): ActionsRowOffer => ({
  kind: 'run',
  id: MOVE_MACHINE_ROW_ID,
  label: hasTarget ? MOVE_LABEL : RECOVERY_LABEL,
  group: 'move',
  order: 30,
  run,
});

/** The source alone is enough for recovery. The dialog offers a new move only when a target is available. */
export const offersMove = (canControl: boolean, daemons: number): boolean => canControl && daemons >= 1;

/** Unknown or refused grants never offer a move; a press may confirm a known step-up or unlock. */
const mayMove = (reach: DaemonReach): boolean =>
  reach.online &&
  [
    ['fleet', 'configure'],
    ['filesystem', 'use'],
  ].every(([capability, axis]) => {
    const kind = reach.authority(capability as 'fleet' | 'filesystem', axis as 'configure' | 'use').kind;
    return kind === 'open' || kind === 'step-up' || kind === 'locked';
  });

function MoveMachineRow({
  client,
  store,
  ferret,
  name,
  canControl,
  offer,
}: {
  readonly client: PluginClient;
  readonly store: MovedStore;
  readonly ferret: string;
  readonly name: string;
  readonly canControl: boolean;
  readonly offer: (id: string, row: ActionsRowOffer | null) => void;
}): ReactNode {
  const reaches = useEveryDaemon();
  const here = useMemo(() => daemonOfClient(client), [client]);
  const from = reaches.find(reach => reach.daemon === here);
  const others = useMemo(() => reaches.filter(reach => reach.daemon !== here && mayMove(reach)), [reaches, here]);
  const ledger = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const [open, setOpen] = useState(false);
  const hasTarget = others.length > 0;
  // A ferret that moved away: the stub's row says where, in text only (a link on a clipped line would be a hidden focusable),
  // so the way there is a row of the ⋯ menu, which is always reachable.
  const hrefOf = useScreenHref();
  const router = useOptionalRouter();
  const leave = useAskBeforeLeaving();
  const gone = ledger.moved[ferret];
  const thereHref =
    gone === undefined ? undefined : hrefOf(gone.daemonId, 'conversation', 'chat', { ferret: gone.ferretId });
  const thereName = reaches.find(reach => reach.daemon === gone?.daemonId)?.machine ?? 'another machine';
  useEffect(() => {
    if (thereHref === undefined) {
      offer(OPEN_MOVED_ROW_ID, null);
      return;
    }
    offer(OPEN_MOVED_ROW_ID, {
      kind: 'run',
      id: OPEN_MOVED_ROW_ID,
      label: `Open on ${thereName}`,
      group: 'move',
      order: 20,
      // The other machine is a page of THIS app: the router opens it without a reload. Only with no router mounted (a harness) is it a new page load.
      run: () => (router === null ? window.location.assign(thereHref) : leave(() => router.navigate(thereHref))),
    });
    return () => offer(OPEN_MOVED_ROW_ID, null);
  }, [offer, router, leave, thereHref, thereName]);
  const offered = offersMove(
    canControl && ledger.moved[ferret] === undefined && from !== undefined && mayMove(from),
    others.length + 1,
  );
  useEffect(() => {
    if (!offered) {
      offer(MOVE_MACHINE_ROW_ID, null);
      return;
    }
    offer(
      MOVE_MACHINE_ROW_ID,
      rowOf(() => setOpen(true), hasTarget),
    );
    return () => offer(MOVE_MACHINE_ROW_ID, null);
  }, [offer, offered, hasTarget]);
  if (ledger.moved[ferret] !== undefined && !open) return <MovedMark ferret={ferret} store={store} />;
  // Withdrawing the menu row must not dismiss the move's progress or recovery receipt. Drawn on the page: running the row puts
  // the menu away, and what stands in the menu with it.
  return open && from !== undefined ? (
    <Floating>
      <MoveMachine
        candidates={others}
        ferret={ferret}
        from={from}
        name={name}
        onClose={() => setOpen(false)}
        onMoved={() => void store.refresh()}
      />
    </Floating>
  ) : null;
}

export const createMoveMachineRowPanel = (client: PluginClient, store: MovedStore): AppComponent<PanelProps> =>
  function MoveMachineRowPanel(props: PanelProps) {
    return isActionsRowSlotProps(props) ? (
      <MoveMachineRow
        canControl={props.canControl}
        client={client}
        ferret={props.ferret}
        name={props.name}
        offer={props.offer}
        store={store}
      />
    ) : null;
  };
